use crate::{store::atomic_json, wiki::protected_bytes, Reply};
use serde_json::{json, Value};
use std::{
    fs, io,
    net::TcpListener,
    path::{Path, PathBuf},
};

const FILE: &str = "network-settings.json";
pub const DEFAULT_PORT: u16 = 8765;

pub fn listen(port: u16) -> io::Result<TcpListener> {
    // Windows permits a wildcard bind alongside a listener on a specific address.
    // Check those interfaces as well so both local and LAN clients reach this service.
    #[cfg(windows)]
    for ip in std::iter::once(std::net::Ipv4Addr::LOCALHOST).chain(lan_addresses()) {
        match TcpListener::bind((ip, port)) {
            Err(e) if e.kind() != io::ErrorKind::AddrNotAvailable => return Err(e),
            _ => {}
        }
    }
    TcpListener::bind(("0.0.0.0", port))
}

/// Prefer an active LAN adapter with an actual IPv4 gateway over VPN and virtual adapters.
#[cfg(windows)]
pub fn lan_addresses() -> Vec<std::net::Ipv4Addr> {
    use std::{mem::size_of, net::Ipv4Addr, ptr};
    use windows_sys::Win32::{
        Foundation::ERROR_BUFFER_OVERFLOW,
        NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
        Networking::WinSock::{AF_INET, SOCKADDR_IN, SOCKET_ADDRESS},
    };
    fn ipv4(address: &SOCKET_ADDRESS) -> Option<Ipv4Addr> {
        if address.lpSockaddr.is_null() || address.iSockaddrLength < size_of::<SOCKADDR_IN>() as i32
        {
            return None;
        }
        // These addresses point into the live GetAdaptersAddresses buffer.
        unsafe {
            let a = &*address.lpSockaddr.cast::<SOCKADDR_IN>();
            (a.sin_family == AF_INET).then(|| Ipv4Addr::from(a.sin_addr.S_un.S_addr.to_ne_bytes()))
        }
    }
    let mut size = 15 * 1024u32;
    let mut candidates = Vec::new();
    for _ in 0..3 {
        // u64 storage provides the alignment required by IP_ADAPTER_ADDRESSES_LH.
        let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
        let mut cursor = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        let status = unsafe {
            GetAdaptersAddresses(
                AF_INET as u32,
                GAA_FLAG_INCLUDE_GATEWAYS,
                ptr::null(),
                cursor,
                &mut size,
            )
        };
        if status == ERROR_BUFFER_OVERFLOW {
            continue;
        }
        if status != 0 {
            break;
        }
        // The linked adapter, gateway and unicast records remain inside buffer during traversal.
        unsafe {
            while let Some(adapter) = cursor.as_ref() {
                cursor = adapter.Next;
                if adapter.OperStatus != IfOperStatusUp
                    || adapter.IfType == IF_TYPE_SOFTWARE_LOOPBACK
                {
                    continue;
                }
                let mut gateway = adapter.FirstGatewayAddress;
                let mut routed = false;
                while let Some(g) = gateway.as_ref() {
                    if ipv4(&g.Address).is_some_and(|ip| !ip.is_unspecified()) {
                        routed = true;
                        break;
                    }
                    gateway = g.Next;
                }
                let mut unicast = adapter.FirstUnicastAddress;
                while let Some(a) = unicast.as_ref() {
                    unicast = a.Next;
                    if let Some(ip) = ipv4(&a.Address) {
                        if ip.is_loopback() || ip.is_unspecified() {
                            continue;
                        }
                        candidates.push((
                            ip.is_link_local(),
                            a.OnLinkPrefixLength == 32,
                            !routed,
                            !matches!(adapter.IfType, IF_TYPE_ETHERNET_CSMACD | IF_TYPE_IEEE80211),
                            adapter.Ipv4Metric,
                            ip,
                        ));
                    }
                }
            }
        }
        break;
    }
    candidates.sort_unstable();
    candidates
        .into_iter()
        .map(|(_, _, _, _, _, ip)| ip)
        .collect()
}

#[cfg(not(windows))]
pub fn lan_addresses() -> Vec<std::net::Ipv4Addr> {
    Vec::new()
}

pub struct Settings {
    pub port: u16,
    token: String,
    dir: PathBuf,
}

#[cfg(windows)]
fn random_key(bytes: &mut [u8; 32]) -> io::Result<()> {
    use windows_sys::Win32::Security::Cryptography::{
        BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
    };
    // With the system RNG flag the provider handle is null; the buffer remains valid for the call.
    let status = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            bytes.as_mut_ptr(),
            32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status == 0 {
        Ok(())
    } else {
        Err(io::Error::other("Windows RNG unavailable"))
    }
}

#[cfg(unix)]
fn random_key(bytes: &mut [u8; 32]) -> io::Result<()> {
    use std::io::Read;
    fs::File::open("/dev/urandom")?.read_exact(bytes)
}

fn port(value: &Value) -> Option<u16> {
    u16::try_from(value.as_u64()?).ok().filter(|p| *p != 0)
}

impl Settings {
    pub fn open(dir: &Path) -> io::Result<Self> {
        let bytes = match fs::read(dir.join(FILE)) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Ok(Self {
                    port: DEFAULT_PORT,
                    token: String::new(),
                    dir: dir.to_owned(),
                })
            }
            Err(e) => return Err(e),
        };
        let value: Value = serde_json::from_slice(&bytes)?;
        let port = port(&value["port"])
            .ok_or_else(|| io::Error::other("Некорректный порт в network-settings.json"))?;
        let encrypted: Vec<u8> = serde_json::from_value(value["credential"].clone())?;
        let token = if encrypted.is_empty() {
            String::new()
        } else {
            String::from_utf8(protected_bytes(&encrypted, false)?).map_err(io::Error::other)?
        };
        Ok(Self {
            port,
            token,
            dir: dir.to_owned(),
        })
    }

    pub fn enabled(&self) -> bool {
        !self.token.is_empty()
    }

    pub fn authorize(&self, header: Option<&str>) -> Result<(), Reply> {
        if !self.enabled() {
            return Err(Reply::error(404, "MCP выключен."));
        }
        let supplied = header
            .and_then(|h| h.split_once(' '))
            .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("Bearer"))
            .map(|(_, key)| key.as_bytes())
            .unwrap_or_default();
        let expected = self.token.as_bytes();
        if supplied.len() != expected.len()
            || supplied
                .iter()
                .zip(expected)
                .fold(0u8, |d, (a, b)| d | (a ^ b))
                != 0
        {
            return Err(Reply::error(401, "Требуется токен MCP.")
                .header("WWW-Authenticate", "Bearer realm=\"OpenProcess MCP\""));
        }
        Ok(())
    }

    pub fn save(&mut self, data: &Value, running: u16) -> Result<Option<String>, Reply> {
        let next = port(&data["port"])
            .ok_or_else(|| Reply::error(422, "Укажите целый порт от 1 до 65535."))?;
        let enable = data["mcpEnabled"]
            .as_bool()
            .ok_or_else(|| Reply::error(422, "Укажите состояние MCP."))?;
        if next != running && next != self.port {
            listen(next).map_err(|_| Reply::error(409, "Указанный порт занят или недоступен."))?;
        }
        let rotate = enable && (!self.enabled() || data["rotateToken"] == true);
        let key = if rotate {
            let mut bytes = [0u8; 32];
            random_key(&mut bytes)
                .map_err(|_| Reply::error(500, "Не удалось создать токен MCP."))?;
            bytes.iter().map(|b| format!("{b:02x}")).collect()
        } else if enable {
            self.token.clone()
        } else {
            String::new()
        };
        let persist = || -> io::Result<()> {
            let credential = if key.is_empty() {
                Vec::new()
            } else {
                protected_bytes(key.as_bytes(), true)?
            };
            atomic_json(
                &self.dir,
                FILE,
                &json!({"port":next,"credential":credential}),
            )
        };
        persist().map_err(|_| Reply::error(500, "Не удалось сохранить настройки сети."))?;
        self.port = next;
        self.token = key;
        Ok(rotate.then(|| self.token.clone()))
    }
}
