# Experimental Linux CLI

From the repository root on Ubuntu 24.04 with the standard anima-lowmem-9 installation, a private working directory and sufficient /dev/shm space, run

    pip install -r secure_io/requirements.txt
    python -m secure_io keygen -o key
    mkdir -m700 seen output
    python -m secure_io pack --key key -i request.json -o request.anim
    python -m secure_io run --seen-dir seen --key key -i request.anim -o response.anim
    python -m secure_io decrypt --key key -i response.anim | python -m secure_io decode -o output

Use a UTF-8 JSON object such as {"prompt":"green hills"} with optional negative_prompt, width/height (multiples of 16 from 256 through 1536, area at least 512²), steps (1–50), cfg (0–20), seed (0 through 2^63−1), fast boolean. Defaults 512², 4, 1, 42, false, anima-q4, euler. Supply --reference PNG (requires SnapRef) and/or --init PNG to pack. LoRA not supported here. Existing CLI unchanged.
Use encode then encrypt for separate CBOR and encryption stages. inspect reports untrusted headers. Default streams are stdin/stdout. Outputs must not exist. Decode writes plaintext. Exit 2 rejects input or I/O failure, 3 returns encrypted generation failure, 130 interrupted. Discard partial streams.

## Wire
One frame up to 32 MiB. AAD is the exact 23 byte header ANIM, version 01, suite 01, kind 01 request or 02 response, uint32 big endian remaining length, random 12 byte nonce. AES-256-GCM ciphertext followed by 16 byte tag. Use a dedicated 32 byte raw random key (0600), transport separately, rotate well before 2^32 total invocations across all senders and immediately on exposure. No password conversion. All key holders can forge messages.
Definite CBOR, shortest integer and length encodings, text keys, finite binary64, bytes, booleans, null. Depth 8, 4096 nodes, 64 entries per collection, 65536 UTF-8 bytes per string. Request adds random request_id (32 lowercase hex), references (array of at most one PNG byte string), optional init_image bytes. Response contains request_id, request_sha256 (lowercase hex of entire input frame), status ok/error, images (PNG byte strings), duration_ms and seed on success or error string. Pair only after authentication and matching both identifiers.

## Trust boundary
The viewer directory is the static Sites app. Select one or both .anim files and the same key locally. No application storage or upload. Trust the served code, host and browser. No guarantee of physical erasure, browser snapshots, swap or protection from VM admins. Sizes and timings are observable. Linux generation uses a private temporary directory in /dev/shm. Forced termination can leave files behind. Inspect and remove stale directories after crashes. Use a trusted installation and isolated worker. No authorization layer is added.
Use one private --seen-dir per key shared by all workers on a filesystem supporting exclusive creation. Empty ID markers persist until manually removed, including after failed generation. Without it, or after deletion, replay is possible. Retry as a new request. Do not expose this experimental CLI as a network service.

## Test only, never reuse this key or nonce

32 zero key bytes, 12 zero nonce bytes. CBOR and complete request in hex

    a26a726571756573745f6964782030303030303030303030303030303030303030303030303030303030303030306670726f6d70746474657374
    414e494d0101010000004a0000000000000000000000006ccd32583c150e1d7311acb7c2d3ad28425033fa07961a44e192c5be453605beed7a81187d7ad14b71d86914773c5087352ea691f5df0b551208845cfe6b292077c0aef4a62bc5775745

## Browser request creation

Choose プロンプトを暗号化, enter a positive prompt and optional negative prompt (up to 65535 UTF-8 bytes each), select the same private binary key as the CLI, and choose 暗号化して保存. The browser downloads request.anim with fresh random ID and nonce, using the pack defaults above. Use the run command above, then open the original request and response together in 復号して確認. Keep the key separate from these files. Switching modes clears input. Only the encrypted request is offered for download.

### Create a key in the browser

In プロンプトを暗号化 choose 新しい鍵を作成してダウンロード. The browser uses Web Crypto to generate 32 random bytes. The downloaded .key is already selected for this request. Confirm the download before encrypting. 同じ鍵を再ダウンロード retrieves the same key until you clear the form, select a different key, change modes, leave or finish encryption. The app cannot recover a lost key. Keep the file private and separate from encrypted messages. On Linux run chmod 600 on the downloaded key before giving its path to --key.
