# ZKCP web: trading images for bitcoin without trust

A seller and a buyer exchange an 88×88 black-and-white image for bitcoin, with no middleman holding the money:

- The seller only gets paid by making public the key `k` that unlocks the image (a Bitcoin HTLC).
- Before paying, the buyer checks a zero-knowledge proof (ZKBoo) that `k` really unlocks the image they want.
- If the seller never claims the payment, the buyer can take it back after a deadline.

This is a learning demo of a *zero-knowledge contingent payment*. It only runs on **Bitcoin Testnet4** with the **UniSat** wallet. The cryptography is written from scratch and has not been audited, so do not use it with real money.

The interface is available in Vietnamese, English and Chinese. The source strings and code comments are in Vietnamese. This README uses the English button labels.

## Running it locally

You need Node.js 24 or newer, and Chrome with the UniSat extension switched to Testnet4.

    npm ci
    npm start          # http://127.0.0.1:5173

To try both sides yourself, open the seller page and the buyer page in two different Chrome profiles, each with its own UniSat wallet. The buyer's wallet needs a small amount of Testnet4 coins from a faucet.

## How a trade works

| Step | Who | What happens | Signed with |
|---|---|---|---|
| 1 | Seller | Draws or opens an image, sets a price and presses "Create sale link" (creates k, c, h, d and pi, then uploads). Sends the link, and publishes the image hash (d) through another channel | |
| 2 | Buyer | Opens the link, enters the image hash, checks pi, and presses the "Lock" button (creates the HTLC, sends the lock to the seller, then pays) | UniSat `sendBitcoin` |
| 3 | Seller | The page says when the money is in the HTLC and safe to claim. Presses the "Claim" button (claims with k) | UniSat `signPsbt` |
| 4 | Buyer | The page reads k from the blockchain and unlocks the image. After the deadline, a "Get refund" button appears instead | UniSat `signPsbt` |

The page updates itself from the blockchain and always says whose turn it is. You can close it and continue later from the same point.

The server is optional: the seller can choose "Create files only" and send `offer.json` and `pi.bin` directly, and the buyer sends back `lock.json`.

## Protocol

| Symbol | What it is | Who knows it |
|---|---|---|
| `m` | The image, a 977-byte PBM (P4) file | The seller; the buyer after the purchase |
| `k` | A random 32-byte key, new for every sale | The seller; public after the claim |
| `d` | `Poseidon(m)`, the image hash | Public |
| `h` | `SHA256(k)` | Public |
| `c` | `m + keystream(k) mod P`, where the keystream is Poseidon in counter mode | Anyone with the link |
| `pi` | Proof of knowing `m` and `k` such that `SHA256(k) = h`, `Poseidon(m) = d` and `c = Enc_k(m)` | Anyone with the link |

`pi` uses ZKBoo with Fiat–Shamir and 137 rounds (a cheating probability of about 2⁻⁸⁰). It is about 36 MB and needs no trusted setup.

The HTLC is a P2WSH address for this script (`src/core/htlc.js`):

    OP_IF
        OP_SHA256 <h> OP_EQUALVERIFY <seller key> OP_CHECKSIG             claim
    OP_ELSE
        <refund height> OP_CLTV OP_DROP <buyer key> OP_CHECKSIG           refund
    OP_ENDIF

- **Safety margin** (`claimMargin`, 1 to 144 blocks, default 6, chosen by the seller when creating the offer): the page refuses to claim when the refund deadline is this close, because k could become public before the claim confirms. The refund deadline must be at least 4 blocks longer than the margin.
- The PSBT sent to UniSat does not contain k. The app takes the signature back, checks it, and only then adds k.
- The blockchain is read and written through blockstream.info, with mempool.space as a fallback (`NETWORKS` in `htlc.js`).

## Temporary storage on the server

The server keeps files in `data/deals/` (change it with `DATA_DIR`), so the two sides don't have to be online at the same time.

- pi is kept for 1 day. The offer and locks are kept for 35 days, because the refund deadline can be up to about 30 days away. The limits are 5 GB in total, 48 MB per pi and 10 locks per sale (`LIMITS` in `storage.mjs`).
- The link is `buyer.html#<id>` with `id = SHA256(offer.json)`, so the storage cannot change the price or the seller's key without being noticed.
- k, the original image and the wallet keys are never uploaded. The seller reads locks and removes a sale with a random token, and the server only keeps the token's SHA256.

## Known limits

- Once the seller claims, k is public, so anyone with the link (and therefore c) can unlock the image. Each buyer should get their own link.
- `pi` only proves that the image matches the d written in the offer. The buyer has to get d from a source they trust, separate from the link.
- The server also delivers the page's code, so users have to trust whoever runs it, or run their own copy.
- k, the image and the locks exist only in localStorage, and there is no backup feature yet. If the seller clears their browser data before claiming, k is lost. If the buyer loses the lock, the page cannot help them get a refund.
- There is no button to raise the fee of a stuck transaction.

## Deploying to a server

You need Docker, a domain name pointing to the server's IP, and ports 80 and 443 free and open to the internet.

    cp .env.example .env            # set DOMAIN to your domain name
    docker compose up -d --build    # run this again after every git pull
    docker compose logs -f          # view the logs

- `app` runs `server.mjs` and exposes no port to the outside. `caddy` listens on 80/443 and gets and renews the HTTPS certificate by itself.
- The stored files live in the `deals` volume and survive restarts and rebuilds. `docker compose down -v` deletes that volume too.
- To use another reverse proxy instead of Caddy, it must provide HTTPS, keep the `Host` header, append the real IP to `X-Forwarded-For` and allow 48 MB request bodies, and the app must run with `TRUST_PROXY=1`.

## Source code

    server.mjs            serves the pages and the storage API
    storage.mjs           files, access control, expiry, limits
    public/               the three HTML pages and the CSS
    src/core/             the protocol, independent of the interface
      field, cipher         Poseidon, encryption, image hashing
      zkboo                 creating and verifying pi
      htlc, deal            script, PSBT, offer.json, lock.json
      chain, progress       reading the blockchain; current step and whose turn it is
    src/                  the interface
      seller, buyer, home   the three pages
      ui, paint, picture    shared parts, drawing board, PNG/JPG to 88×88
      wallet, transfer      UniSat, sending files through the server
      worker                runs the prover and verifier in the background
      i18n, messages        language switching, translation table
    test/                 tests

Interface text is written in Vietnamese directly in the code, and the translations are in `src/messages.js`.

## Tests

    npm test              # cryptography, fraud, HTLC, timeouts
    npm run test:e2e      # the whole trade in Chromium, with a fake UniSat wallet
    node test/unisat.mjs <folder of the unpacked UniSat extension>

- `test:e2e` needs Playwright's Chromium, or set `CHROMIUM=/usr/bin/google-chrome`. It takes about 1 minute.
- **The HTLC and browser tests run on a real Bitcoin Core 29 node, so Docker must be running.** `test/bitcoin-core.mjs` starts a private regtest node in a temporary container and removes it at the end. The first run downloads the image (about 60 MB). No coins are needed.
- The app itself still runs in Testnet4 mode. The helper answers its Esplora requests from the node and only converts the address prefix (`tb1` to `bcrt1` and back). The scripts and signatures are the same on both networks.
- `unisat.mjs` signs with the real extension, but answers in place of UniSat's server API, because that server blocks automated browsers.

## Test scenarios

Test names are in Vietnamese; the tables below describe what each one checks. The browser test (`test/e2e.mjs`) covers all three groups in one run, so it has no command per group: use `npm run test:e2e`.

### Successful trade

| Scenario | Expected result | File |
|---|---|---|
| The seller creates a link, the buyer checks the proof and locks the payment, the seller claims it | The buyer's page unlocks the image | `test/e2e.mjs` |
| The same trade with files sent by hand instead of a link | The buyer's page unlocks the image | `test/e2e.mjs` |
| The seller claims with the right `k` and signature | The transaction is accepted, and the buyer reads `k` from it even before it confirms | `test/htlc.test.mjs` |
| An honest proof is created and verified | The proof is accepted | `test/core.test.mjs` |

    node --test --test-name-pattern="^claim:|^prove/verify" test/htlc.test.mjs test/core.test.mjs

These two tests also contain some of the fraud cases below.

### Fraud

| Scenario | Expected result | File |
|---|---|---|
| The seller encrypts a junk file instead of the image | The proof is rejected | `test/cheat-file.test.mjs` |
| The seller gives the hash `h` of a different key | The proof is rejected | `test/cheat-key.test.mjs` |
| `d`, `h`, `c` or `pi` is modified, or `pi` is cut short | The proof is rejected | `test/core.test.mjs` |
| Someone claims with a wrong `k` | The transaction is rejected | `test/htlc.test.mjs` |
| A thief who has seen `k` signs with their own key, or changes the receiving address | The transaction is rejected | `test/htlc.test.mjs` |
| `lock.json` is modified (deadline, key or `h`) | The seller's side refuses the file | `test/htlc.test.mjs` |
| The buyer is given a forged `pi.bin`, or an image hash that doesn't match | The page doesn't offer to lock the payment | `test/e2e.mjs` |

    node --test test/cheat-*.test.mjs test/core.test.mjs
    node --test --test-name-pattern="^claim:|lock\.json" test/htlc.test.mjs

### Timeout

| Scenario | Expected result | File |
|---|---|---|
| The buyer asks for a refund before the deadline | The transaction is rejected | `test/htlc.test.mjs` |
| The buyer asks for a refund after the deadline | The transaction is accepted, and `k` stays secret | `test/htlc.test.mjs` |
| The seller tries to claim within the safety margin | The app refuses, so `k` is not revealed | `test/htlc.test.mjs`, `test/progress.test.mjs` |
| The seller never claims | The buyer's page offers a refund, and the buyer gets the money back | `test/e2e.mjs` |

    node --test --test-name-pattern="^refund:|offer" test/htlc.test.mjs
    node --test test/progress.test.mjs
