//! Debug bin: raw tokio-websockets upgrade against the worker relay.
//! Mimics exactly what iroh-relay's client does, and prints the HTTP
//! handshake response and the first binary message (ServerChallenge).
use futures_util::StreamExt;
use tokio_websockets::{ClientBuilder, Message};
use http::header::{HeaderName, SEC_WEBSOCKET_PROTOCOL};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let url = std::env::var("WS_URL").unwrap_or_else(|_| "ws://127.0.0.1:8787/relay".to_string());
    println!("connecting {url}");

    let builder = ClientBuilder::new()
        .uri(&url)?
        .add_header(
            SEC_WEBSOCKET_PROTOCOL,
            "iroh-relay-v2, iroh-relay-v1".parse()?,
        )?
        .config(tokio_websockets::Config::default().flush_threshold(usize::MAX));

    let (mut conn, response) = builder.connect().await?;
    println!("HTTP status: {}", response.status());
    println!("HTTP headers:");
    for (name, value) in response.headers() {
        println!("  {name}: {value:?}");
    }

    match tokio::time::timeout(std::time::Duration::from_secs(5), conn.next()).await {
        Ok(Some(Ok(msg))) => {
            if msg.is_binary() {
                let b: Vec<u8> = msg.into_payload().to_vec();
                println!("first message: binary {} bytes: {}", b.len(), hex(&b));
                if !b.is_empty() && b[0] == 0 {
                    println!("first byte 0x00 = ServerChallenge ✓");
                }
            } else {
                println!("first message: text/non-binary: {msg:?}");
            }
        }
        Ok(Some(Err(e))) => println!("first message error: {e}"),
        Ok(None) => println!("stream ended prematurely"),
        Err(_) => println!("timed out waiting for first message"),
    }
    Ok(())
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).take(48).collect::<String>()
}