//! Development bridge: exposes the backend over loopback HTTP so the UI can run in a normal
//! browser (fast iteration, Playwright tests). NOT part of the AppImage.
//! `POST /rpc {method, params}`, `GET /events` (SSE) and `GET /plugin-view/…`. Vite proxies them.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use studio_core::{Config, Studio};

fn main() -> std::io::Result<()> {
    // Whoever started us (a test, usually) may end without a chance to stop us.
    unsafe { libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) };
    let port: u16 = std::env::var("STUDIO_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(4517);
    // Not in /tmp, where another user could leave settings that name their own programs.
    let home = || PathBuf::from(std::env::var_os("HOME").expect("HOME or STUDIO_DATA")).join(".local/share/foundry-studio-dev");
    let data_dir = std::env::var_os("STUDIO_DATA").map_or_else(home, PathBuf::from);
    let clients: Arc<Mutex<Vec<Sender<String>>>> = Default::default();
    let c = clients.clone();
    let studio = Studio::new(
        Config { data_dir, bundled_tools: None },
        Arc::new(move |topic, payload| {
            let msg = format!("data: {}\n\n", json!({ "topic": topic, "payload": payload }));
            c.lock().unwrap().retain(|tx| tx.send(msg.clone()).is_ok());
        }),
    )
    .expect("studio");
    // Exit cleanly (stopping Anvil and terminals) when the parent goes away or signals us.
    let st = studio.clone();
    let mut signals = signal_hook::iterator::Signals::new([signal_hook::consts::SIGTERM, signal_hook::consts::SIGINT])?;
    std::thread::spawn(move || {
        signals.forever().next();
        st.shutdown();
        std::process::exit(0);
    });
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    println!("dev backend on http://127.0.0.1:{port}");
    for s in listener.incoming().flatten() {
        let (studio, clients) = (studio.clone(), clients.clone());
        std::thread::spawn(move || {
            let _ = serve(s, &studio, &clients);
        });
    }
    Ok(())
}

fn serve(s: TcpStream, studio: &Arc<Studio>, clients: &Mutex<Vec<Sender<String>>>) -> std::io::Result<()> {
    let mut r = BufReader::new(s.try_clone()?);
    let mut w = s;
    let mut line = String::new();
    r.read_line(&mut line)?;
    let request = line.clone();
    let (mut len, mut bridged, mut local) = (0usize, false, false);
    loop {
        line.clear();
        if r.read_line(&mut line)? == 0 || line.trim().is_empty() {
            break;
        }
        let l = line.to_ascii_lowercase();
        if let Some(v) = l.strip_prefix("content-length:") {
            len = v.trim().parse().unwrap_or(0);
        }
        // A custom header forces a CORS preflight, which we never answer: other sites cannot call us.
        bridged |= l.starts_with("x-studio:");
        // A page that rebinds its own name to 127.0.0.1 would count as same-origin; its Host gives it away.
        if let Some(h) = l.strip_prefix("host:") {
            local = matches!(h.trim().rsplit_once(':').map_or(h.trim(), |(name, _)| name), "127.0.0.1" | "localhost");
        }
    }
    if local && request.starts_with("GET /events") {
        write!(w, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\n\r\n: hi\n\n")?;
        let (tx, rx) = channel();
        clients.lock().unwrap().push(tx);
        for m in rx {
            w.write_all(m.as_bytes())?;
        }
        return Ok(());
    }
    if let Some(path) = request.strip_prefix("GET /plugin-view").filter(|_| local) {
        let (status, body) = studio.plugin_view(path.split([' ', '?']).next().unwrap_or(""));
        let headers: String = studio_core::VIEW_HEADERS.iter().map(|(k, v)| [k, ": ", v, "\r\n"].concat()).collect();
        let reason = if status == 200 { "OK" } else { "Forbidden" };
        return write!(
            w,
            "HTTP/1.1 {status} {reason}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }
    let (status, body) = if local && bridged && request.starts_with("POST /rpc") && len < 32 << 20 {
        let mut b = vec![0; len];
        r.read_exact(&mut b)?;
        let req: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
        match studio.call(req["method"].as_str().unwrap_or(""), req["params"].clone()) {
            Ok(v) => ("200 OK", json!({ "ok": v })),
            Err(e) => ("200 OK", json!({ "err": e.to_json() })),
        }
    } else {
        ("403 Forbidden", json!({}))
    };
    let body = body.to_string();
    write!(
        w,
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}
