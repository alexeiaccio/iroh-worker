//! W4 experiment surface. In-browser, the REAL iroh 1.0.3 + iroh-docs 0.101
//! wasm stack connects to the relay at `relay_url` via `RelayMode::Custom`,
//! so the exact S7 dial path (docs engine sync over a relay) runs in the
//! browser. A test page drives two sessions (A and B) through a join flow
//! and records the outcome per attempt.
//!
//! This is the wasm mirror of `consumer/` (native); same engine assembly.

use std::str::FromStr;
use std::sync::Mutex;

use bytes::Bytes;
use iroh::{Endpoint, RelayMode, RelayUrl, SecretKey, endpoint::presets, protocol::Router};
use iroh_blobs::store::mem::MemStore;
use iroh_docs::{DocTicket, api::protocol::{AddrInfoOptions, ShareMode}};
use wasm_bindgen::prelude::*;

struct Session {
    docs: iroh_docs::api::DocsApi,
}

static SESSIONS: Mutex<Vec<Option<Session>>> = Mutex::new(Vec::new());

fn session(id: u32) -> &'static Session {
    let guard = SESSIONS.lock().unwrap();
    guard[id as usize].as_ref().expect("session must be initialized")
}

#[wasm_bindgen]
pub fn init_log() {
    console_error_panic_hook::set_once();
    tracing_wasm::set_as_global_default_with_config(
        tracing_wasm::WASMLayerConfig::default().set_max_level(tracing::Level::DEBUG),
    );
}

/// Build a docs engine (the full S7 stack) bound to a custom relay.
#[wasm_bindgen]
pub async fn init_session(relay_url: String) -> Result<u32, JsValue> {
    let relay_url: RelayUrl = relay_url.parse().map_err(js_err)?;
    let sk = SecretKey::generate();
    let endpoint = Endpoint::builder(presets::Minimal)
        .secret_key(sk)
        .relay_mode(RelayMode::custom([relay_url]))
        .bind()
        .await
        .map_err(js_err)?;
    let mut router = Router::builder(endpoint.clone());
    let gossip = iroh_gossip::net::Gossip::builder().spawn(endpoint.clone());
    let mem_store = MemStore::new();
    let blobs: iroh_blobs::api::Store = (*mem_store).clone().into();
    let docs = iroh_docs::protocol::Docs::memory()
        .spawn(endpoint.clone(), blobs.clone(), gossip.clone())
        .await
        .map_err(js_err)?;
    router = router.accept(iroh_blobs::ALPN, iroh_blobs::BlobsProtocol::new(&blobs, None));
    router = router.accept(iroh_gossip::ALPN, gossip.clone());
    router = router.accept(iroh_docs::ALPN, docs.clone());
    let _router = router.spawn();

    let mut guard = SESSIONS.lock().unwrap();
    let id = guard.len() as u32;
    guard.push(Some(Session { docs: docs.api().clone() }));
    Ok(id)
}

/// Create a doc, set key=value, share a RelayAndAddresses ticket. Returns the ticket string.
#[wasm_bindgen]
pub async fn create_and_share(id: u32, key: String, value: String) -> Result<String, JsValue> {
    let author = session(id).docs.author_default().await.map_err(js_err)?;
    let doc = session(id).docs.create().await.map_err(js_err)?;
    doc.set_bytes(author, Bytes::from(key.clone()), Bytes::from(value.clone()))
        .await
        .map_err(js_err)?;
    let ticket = doc
        .share(ShareMode::Write, AddrInfoOptions::RelayAndAddresses)
        .await
        .map_err(js_err)?;
    Ok(ticket.to_string())
}

/// Import the given ticket and sync. Waits (up to timeout_ms) for the entry
/// with `key` to arrive via live `InsertRemote`. Returns a stats object:
/// { "got_entry": bool, "insert_events": u32, "sync_finished": bool }
#[wasm_bindgen]
pub async fn join_and_stats(
    id: u32,
    ticket: String,
    key: String,
    timeout_ms: u32,
) -> Result<js_sys::Object, JsValue> {
    let doc_ticket: DocTicket = ticket.parse().map_err(js_err)?;
    let (_doc, mut live) = session(id)
        .docs
        .import_and_subscribe(doc_ticket)
        .await
        .map_err(js_err)?;
    let mut insert_events = 0u32;
    let mut sync_finished = false;
    let mut got_entry = false;
    let deadline =
        n0_future::time::Instant::now() + n0_future::time::Duration::from_millis(timeout_ms as u64);
    while n0_future::time::Instant::now() < deadline {
        match n0_future::time::timeout(
            n0_future::time::Duration::from_secs(1),
            live.next(),
        )
        .await
        {
            Ok(Some(Ok(iroh_docs::engine::LiveEvent::InsertRemote { entry, .. }))) => {
                insert_events += 1;
                if entry.key().as_ref() == key.as_bytes() {
                    got_entry = true;
                    break;
                }
            }
            Ok(Some(Ok(iroh_docs::engine::LiveEvent::SyncFinished { .. }))) => {
                sync_finished = true;
            }
            Ok(Some(Ok(_))) => {}
            Ok(Some(Err(e))) => return Err(js_err(e)),
            Ok(None) => return Err(JsValue::from_str("live stream ended")),
            Err(_) => {}
        }
    }
    let stats = js_sys::Object::new();
    js_sys::Reflect::set(&stats, &JsValue::from_str("got_entry"), &JsValue::from_bool(got_entry))?;
    js_sys::Reflect::set(&stats, &JsValue::from_str("insert_events"), &JsValue::from_f64(insert_events.into()))?;
    js_sys::Reflect::set(&stats, &JsValue::from_str("sync_finished"), &JsValue::from_bool(sync_finished))?;
    Ok(stats)
}

fn js_err<E: std::fmt::Display>(e: E) -> JsValue {
    JsValue::from_str(&e.to_string())
}
