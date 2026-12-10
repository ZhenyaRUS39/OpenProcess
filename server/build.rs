use std::{env, fs, io, path::Path};

fn assets(dir: &Path, web: &Path, entries: &mut String) -> io::Result<()> {
    let mut paths: Vec<_> = fs::read_dir(dir)?.collect::<Result<_, _>>()?;
    paths.sort_by_key(|e| e.file_name());
    for entry in paths {
        let path = entry.path();
        if entry.file_type()?.is_dir() {
            assets(&path, web, entries)?;
        } else if entry.file_type()?.is_file() {
            let relative = path
                .strip_prefix(web)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            entries.push_str(&format!(
                "({:?}, include_bytes!({:?})),\n",
                format!("/{relative}"),
                path
            ));
        }
    }
    Ok(())
}

fn main() -> io::Result<()> {
    let web = Path::new(env!("CARGO_MANIFEST_DIR")).join("../web");
    println!("cargo:rerun-if-changed={}", web.display());
    let mut table = String::from("&[\n");
    assets(&web, &web, &mut table)?;
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    for name in [
        "construction-finance.json",
        "concrete-acceptance.json",
        "arithmetic-lineage.json",
        "video-startup.json",
        "receivables-aging.json",
    ] {
        let file = root.join("examples").join(name);
        println!("cargo:rerun-if-changed={}", file.display());
        table.push_str(&format!("(\"/examples/{name}\", include_bytes!({file:?})),\n"));
    }
    table.push_str("]\n");
    fs::write(
        Path::new(&env::var_os("OUT_DIR").unwrap()).join("assets.rs"),
        table,
    )
}
