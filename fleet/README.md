# Fleet fault tests

Several cache servers, each its own Node process in its own container, run traffic against
standalone Redis, Sentinel or Redis Cluster while the runner injects real faults: it pauses Redis,
stops a primary, or kills a server that holds a lease. Results are in
[BENCHMARKS.md](../BENCHMARKS.md#a-fleet-of-servers-under-faults).

```sh
npm run build
node fleet/run.mjs                    # every scenario, about 25 minutes
node fleet/run.mjs steady keep-fresh  # some of them
node fleet/run.mjs --down             # remove the fleet's containers and volumes
```

You need Docker with Compose and about 2 GB of free disk for the images. The runner only touches
containers of the `lazy-layers-fleet` Compose project, and faults only target its Redis services.

## What a server does

Each server (`app.mjs`) uses `setupCache` with the client options `setupCache` gives its own
clients. A second Redis stands in for the database ("origin"): loaders read an item's version from
it, and writers bump the version there, then call `cache.set` or `cache.invalidate`.

A sample of reads records the item's version and change time before reading. A read that returns an
older version than the one the origin had when the read started is **stale**, and its age is how
long after the change it happened. Each server also reports throughput, latency, origin loads, event
loop delay, RSS, off-thread compression jobs, the delay between publishing an invalidation and
receiving it (bus lag), the cache events it saw, and the messages of failing L2 and bus calls.

## Scenarios

| Name | Topology | What happens |
| --- | --- | --- |
| `steady` | standalone | 6 servers, skewed reads over 20,000 keys, 1% writes, Stream bus |
| `stampede` | standalone | 6 servers × 200 callers ask for the same 20 cold keys at once |
| `large-inline` | standalone | 5% of values are 256 KiB to 1 MiB, compressed on the main thread |
| `large-offthread` | standalone | the same, compressed on the libuv pool |
| `outage-stream` | standalone | Redis frozen for 4 s (`docker pause`), Stream bus |
| `outage-pubsub` | standalone | the same with the pub/sub bus |
| `sentinel-failover` | Sentinel | the primary is stopped; Sentinel promotes the replica |
| `cluster-steady` | Cluster | 3 primaries, 3 replicas, steady traffic |
| `cluster-failover` | Cluster | one primary is stopped; its replica takes over |
| `app-crash` | standalone | a server is killed while it holds a lease; 3 others wait on it |
| `keep-fresh` | standalone | 50 kept-fresh keys with a 2 s TTL expire in Redis again and again |

Checks that fail print `✖`: fault-free runs must not serve a value staler than the bus takes to
deliver, the stampede must load each key once fleet-wide, a crash must not leave waiters without a
value, and keep-fresh must load about once per expiry.

Every run writes its full results, including a per-second timeline, to `fleet/results/`.

## Reading the numbers

All servers, Redis and the origin share one machine, so throughput mostly shows how busy that
machine was. Compare scenarios from the same run, and runs on an otherwise idle machine. Stale
reads, origin loads and errors do not depend on the machine's speed in the same way.
