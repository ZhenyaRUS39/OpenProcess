use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use crate::{model, Reply, BODY_LIMIT};

pub struct Store {
    snapshot: Value,
    dir: PathBuf,
    _lock: File,
}

pub enum SaveError {
    Conflict(u64),
    Storage(&'static str),
}

impl SaveError {
    pub fn message(&self) -> String {
        match self {
            Self::Conflict(revision) => format!("Проект уже изменён. Прочитайте актуальную версию {revision} и повторите сохранение."),
            Self::Storage(message) => message.to_string(),
        }
    }
    pub fn reply(self) -> Reply {
        match self {
            Self::Conflict(revision) => {
                Reply::json(409, &json!({"error":self.message(),"revision":revision}))
            }
            Self::Storage(message) => Reply::error(500, message),
        }
    }
}

impl Store {
    pub fn open(dir: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&dir)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("project.lock"))?;
        lock.try_lock().map_err(|e| io::Error::other(format!("Не удалось заблокировать папку данных. Возможно, она уже открыта другим OpenProcess. {e}")))?;
        let snapshot = match File::open(dir.join("project.json")) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => json!({"revision":0,"project":null}),
            Err(e) => return Err(e),
            Ok(file) => {
                let mut bytes = Vec::new();
                file.take((BODY_LIMIT + 1025) as u64)
                    .read_to_end(&mut bytes)?;
                let saved: Value = serde_json::from_slice(&bytes).map_err(io::Error::other)?;
                if bytes.len() > BODY_LIMIT + 1024 || saved["revision"].as_u64().is_none() {
                    return Err(io::Error::other("Некорректный файл project.json"));
                }
                model::validate(&saved["project"]).map_err(io::Error::other)?;
                saved
            }
        };
        Ok(Self {
            snapshot,
            dir,
            _lock: lock,
        })
    }

    pub fn get(&self) -> Reply {
        Reply::json(200, &self.snapshot)
    }

    pub fn snapshot(&self) -> &Value {
        &self.snapshot
    }

    pub fn save(&mut self, revision: u64, project: Value) -> Result<u64, SaveError> {
        let current = self.snapshot["revision"].as_u64().unwrap();
        if revision != current {
            return Err(SaveError::Conflict(current));
        }
        let next = current
            .checked_add(1)
            .ok_or(SaveError::Storage("Исчерпан номер версии."))?;
        let snapshot = json!({"revision":next, "project":project});
        let commit = || -> io::Result<()> {
            if current > 0 {
                atomic_json(&self.dir, "project.json.bak", &self.snapshot)?;
            }
            atomic_json(&self.dir, "project.json", &snapshot)
        };
        commit().map_err(|e| {
            eprintln!("Ошибка записи: {e}");
            SaveError::Storage("Не удалось записать проект на диск сервера.")
        })?;
        self.snapshot = snapshot;
        Ok(next)
    }
}

pub(crate) fn atomic_json(dir: &Path, name: &str, data: &Value) -> io::Result<()> {
    let temp = dir.join(format!("{name}.tmp"));
    let mut options = OpenOptions::new();
    options.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temp)?;
    file.write_all(&serde_json::to_vec(data)?)?;
    file.sync_all()?;
    drop(file);
    fs::rename(temp, dir.join(name))
}
