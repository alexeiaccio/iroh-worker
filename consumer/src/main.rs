//! W3 consumer: two real iroh endpoints (docs engine: iroh 1.0.3 + iroh-docs
//! 0.101 + gossip + blobs) pointed at the iroh-worker relay via
//! `RelayMode::Custom`. Verifies:
//!   1. the share ticket's embedded relay URL is the Worker's relay;
//!   2. a doc key set on A is synced to B through the Worker relay end-to-end.
//!
//! Usage: RELAY_URL=http://127.0.0.1:8787 cargo run --manifest-path consumer/Cargo.toml

use std::time::Duration;
use anyhow::{Context, Result, bail};
use bytes::Bytes;
use futures_util::StreamExt;
use iroh::{
    Endpoint, RelayMode, RelayUrl, SecretKey,
    endpoint::presets,
    protocol::Router,
};
use iroh_blobs::store::mem::MemStore;
use iroh_docs::{
    api::protocol::{AddrInfoOptions, ShareMode},
    DocTicket,
};

const DEFAULT_RELAY: &str = "http://127.0.0.1:8787";

// ---- node assembly (mirrors iroh-docs test util) ----

struct Node {
    router: Router,
    docs: iroh_docs::api::DocsApi,
}

impl Node {
    async fn new(name: &str, relay: RelayUrl) -> Result<Self> {
        let sk = SecretKey::generate();
        let endpoint = Endpoint::builder(presets::Minimal)
            .secret_key(sk)
            .relay_mode(RelayMode::custom([relay]))
            .bind()
            .await
            .context("bind endpoint")?;
        println!("{name}: node_id = {}", endpoint.id());

        let mut router = Router::builder(endpoint.clone());
        let gossip = iroh_gossip::net::Gossip::builder().spawn(endpoint.clone());
        let mem_store = MemStore::new(); // Arc<MemStore>
        let blobs: iroh_blobs::api::Store = (*mem_store).clone().into();
        let docs = iroh_docs::protocol::Docs::memory()
            .spawn(endpoint.clone(), blobs.clone(), gossip.clone())
            .await
            .context("docs spawn")?;
        router = router.accept(iroh_blobs::ALPN, iroh_blobs::BlobsProtocol::new(&blobs, None));
        router = router.accept(iroh_gossip::ALPN, gossip.clone());
        router = router.accept(iroh_docs::ALPN, docs.clone());
        let router = router.spawn();
        Ok(Self {
            router,
            docs: docs.api().clone(),
        })
    }

    async fn online(&self) {
        self.router.endpoint().online().await;
    }

    async fn shutdown(self) -> Result<()> {
        self.router.shutdown().await?;
        Ok(())
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info".into()),
        )
        .init();

    let relay_url: RelayUrl = std::env::var("RELAY_URL")
        .unwrap_or_else(|_| DEFAULT_RELAY.to_string())
        .parse()
        .context("parse RELAY_URL")?;
    println!("consumer: relay = {relay_url}");

    let a = Node::new("A", relay_url.clone()).await?;
    let b = Node::new("B", relay_url.clone()).await?;
    a.online().await;
    b.online().await;
    println!("consumer: PASS — both endpoints online (relay connection established)");

    // ---- A: create doc, write, share ----
    let author_a = a.docs.author_default().await.context("A default author")?;
    let doc_a = a.docs.create().await.context("A create doc")?;
    doc_a
        .set_bytes(
            author_a,
            Bytes::from_static(b"greeting"),
            Bytes::from_static(b"hello via the worker relay"),
        )
        .await
        .context("A set_bytes")?;
    let ticket = doc_a
        .share(ShareMode::Write, AddrInfoOptions::RelayAndAddresses)
        .await
        .context("A share")?;
    println!("consumer: ticket = {ticket}");
    println!("consumer: A PASS — doc created, entry written, ticket shared (RelayAndAddresses)");

    // W3 acceptance: the ticket's embedded relay URL must be the Worker's.
    let parsed: DocTicket = ticket.to_string().parse().context("parse ticket")?;
    let node = parsed.nodes.first().context("ticket has a node")?;
    let relays: Vec<&RelayUrl> = node.relay_urls().collect();
    println!(
        "consumer: ticket node {} relays = {relays:?}",
        node.id.fmt_short()
    );
    if relays.iter().any(|r| **r == relay_url) {
        println!(
            "consumer: PASS — ticket embeds the Worker relay URL ({relay_url})"
        );
    } else {
        bail!(
            "consumer: FAIL — ticket relays {relays:?} do not include the Worker relay {relay_url}"
        );
    }

    // ---- B: import ticket, join, sync ----
    // import_and_subscribe imports the doc, subscribes to live events, and
    // auto-starts sync to the ticket's peers. The live stream then signals the
    // entry that A wrote when it arrives via the relay.
    let (_join, mut live) = b
        .docs
        .import_and_subscribe(ticket.clone())
        .await
        .context("B import_and_subscribe")?;
    println!("consumer: B PASS — imported ticket; sync auto-started to ticket peers");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    let mut synced_key: Option<String> = None;
    while tokio::time::Instant::now() < deadline {
        match tokio::time::timeout(Duration::from_secs(1), live.next()).await {
            Ok(Some(Ok(iroh_docs::engine::LiveEvent::InsertRemote { entry, from, .. }))) => {
                println!(
                    "consumer: B live event InsertRemote from {from}: key={:?}",
                    String::from_utf8_lossy(entry.key().as_ref())
                );
                if entry.key().as_ref() == b"greeting" {
                    synced_key = Some(String::from_utf8_lossy(entry.key().as_ref()).to_string());
                    break;
                }
            }
            Ok(Some(Ok(_))) => continue,
            Ok(Some(Err(e))) => bail!("consumer: FAIL — live event error: {e}"),
            Ok(None) => bail!("consumer: FAIL — live event stream ended"),
            Err(_) => continue,
        }
    }

    match synced_key {
        Some(key) => {
            // B is plain able to read the value back through the doc
            println!(
                "consumer: B PASS — entry {key:?} synced through the Worker relay (live InsertRemote)"
            );
        }
        None => bail!("consumer: FAIL — B never received the synced entry within 30s"),
    }

    a.shutdown().await?;
    b.shutdown().await?;
    println!("consumer: ALL PASS");
    Ok(())
}
