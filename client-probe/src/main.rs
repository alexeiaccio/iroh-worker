//! e2e against the iroh-worker relay using the real `iroh-relay` 1.0.3 client.
//! The native client talks WS just like browsers (relay traffic is WebSocket
//! in the 1.0.x line), so this directly validates the wire format the Worker
//! serves to browser clients.
//!
//! Usage: RELAY_URL=http://127.0.0.1:8787 cargo run --manifest-path client-probe/Cargo.toml

use std::{error::Error, time::Duration};

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use iroh_base::{RelayUrl, SecretKey};
use iroh_dns::dns::DnsResolver;
use iroh_relay::{
    client::Client,
    protos::relay::{ClientToRelayMsg, Datagrams, RelayToClientMsg},
    tls::{CaTlsConfig, default_provider},
};
use tokio::time::timeout;

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,iroh_relay=debug".into()),
        )
        .init();

    let url: RelayUrl = std::env::var("RELAY_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:8787".to_string())
        .parse()?;
    println!("probe: relay = {url} (client rewrites to ws:// for the socket)");

    let sk_a = SecretKey::generate();
    let sk_b = SecretKey::generate();

    let mut a = connect(&url, sk_a.clone()).await?;
    let mut b = connect(&url, sk_b.clone()).await?;
    let pk_a = sk_a.public();
    let pk_b = sk_b.public();
    println!("probe: A={pk_a}");
    println!("probe: B={pk_b}");
    println!("probe: PASS — both client handshakes completed (ServerChallenge → ClientAuth → ConfirmsAuth)");

    // A → B datagram
    let hello = b"hello from A through the worker relay".to_vec();
    a.send(ClientToRelayMsg::Datagrams {
        dst_endpoint_id: pk_b,
        datagrams: Datagrams::from(Bytes::copy_from_slice(&hello)),
    })
    .await?;
    let frame = wait_msg(&mut b, Duration::from_secs(10)).await?;
    match frame {
        RelayToClientMsg::Datagrams {
            remote_endpoint_id,
            datagrams,
        } if remote_endpoint_id == pk_a && datagrams.contents.as_ref() == hello.as_slice() => {
            println!("probe: PASS — A → B datagram round-tripped (src=A, payload intact)");
        }
        other => {
            return Err(format!("probe: FAIL — expected A's datagram on B, got {other:?}").into());
        }
    }

    // B → A datagram
    let howdy = b"hi back to A".to_vec();
    b.send(ClientToRelayMsg::Datagrams {
        dst_endpoint_id: pk_a,
        datagrams: Datagrams::from(Bytes::copy_from_slice(&howdy)),
    })
    .await?;
    let frame = wait_msg(&mut a, Duration::from_secs(10)).await?;
    match frame {
        RelayToClientMsg::Datagrams {
            remote_endpoint_id,
            datagrams,
        } if remote_endpoint_id == pk_b && datagrams.contents.as_ref() == howdy.as_slice() => {
            println!("probe: PASS — B → A datagram round-tripped (src=B, payload intact)");
        }
        other => {
            return Err(format!("probe: FAIL — expected B's datagram on A, got {other:?}").into());
        }
    }

    // A disconnect → B should get EndpointGone(A) (A had sent to B)
    drop(a);
    let frame = wait_msg(&mut b, Duration::from_secs(10)).await?;
    match frame {
        RelayToClientMsg::EndpointGone(key) if key == pk_a => {
            println!("probe: PASS — EndpointGone(A) delivered to B after A disconnected");
        }
        other => {
            return Err(format!("probe: FAIL — expected EndpointGone(A), got {other:?}").into());
        }
    }

    // client Ping → server Pong echo
    let payload = [0x69u8; 8];
    b.send(ClientToRelayMsg::Ping(payload)).await?;
    let frame = wait_msg(&mut b, Duration::from_secs(10)).await?;
    match frame {
        RelayToClientMsg::Pong(data) if data == payload => {
            println!("probe: PASS — client Ping echoed by relay Pong");
        }
        other => {
            return Err(format!("probe: FAIL — expected Pong, got {other:?}").into());
        }
    }

    // server keepalive Ping: respond with Pong, connection must survive
    let frame = wait_msg(&mut b, Duration::from_secs(25)).await?;
    match frame {
        RelayToClientMsg::Ping(data) => {
            b.send(ClientToRelayMsg::Pong(data)).await?;
            tokio::time::sleep(Duration::from_secs(2)).await;
            println!("probe: PASS — server keepalive Ping answered, connection alive");
        }
        other => {
            return Err(format!("probe: FAIL — expected server Ping, got {other:?}").into());
        }
    }

    b.close().await?;
    println!("probe: ALL PASS");
    Ok(())
}

async fn connect(url: &RelayUrl, sk: SecretKey) -> Result<Client, Box<dyn Error>> {
    let tls = CaTlsConfig::insecure_skip_verify()
        .client_config(default_provider())
        .map_err(|e| -> Box<dyn Error> { format!("tls config: {e}").into() })?;
    let client = iroh_relay::client::ClientBuilder::new(url.clone(), sk, DnsResolver::new())
        .tls_client_config(tls);
    Ok(timeout(Duration::from_secs(15), client.connect())
        .await
        .map_err(|_| -> Box<dyn Error> { "connect timed out".into() })??)
}

async fn wait_msg(
    client: &mut Client,
    dur: Duration,
) -> Result<RelayToClientMsg, Box<dyn Error>> {
    Ok(timeout(dur, client.next())
        .await
        .map_err(|_| -> Box<dyn Error> { "timed out waiting for message".into() })?
        .ok_or_else(|| -> Box<dyn Error> { "stream ended".into() })?
        .map_err(|e| -> Box<dyn Error> { format!("recv error: {e}").into() })?)
}