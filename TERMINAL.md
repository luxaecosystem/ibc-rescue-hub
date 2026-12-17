# LUXA IBC Rescue Hub — Terminal Guide

Il terminale integrato in **IBC Rescue Hub** permette di diagnosticare voucher IBC, verificare canali e generare comandi di recupero direttamente dall'interfaccia web, scegliendo tra due modalità: **Browser** (100% client-side) e **Server** (backend isolato ad alte prestazioni).

---

## 1. Modalità disponibili

| Modalità | Dove gira | Ideale per |
| :--- | :--- | :--- |
| **Browser** | 100% nel browser dell'utente | Scansioni rapide client-side, conversioni Bech32, hash IBC, export immediato `JSON` / `CSV` |
| **Server** | Sandbox isolata su `cli.luxaecosystem.xyz` | Scansioni CLI complete (`ibc_rescue_cli.py`), trace hop-by-hop, verifica canali/client e stato tx IBC con cache |

Puoi passare da una modalità all'altra cliccando **`Browser`** o **`Server`** nella barra superiore del terminale.

---

## 2. Comandi principali

### Comandi comuni
- `help` — Mostra la lista dei comandi disponibili nella modalità attiva.
- `scan <indirizzo> [--chains chain1,chain2,...]` — Scansiona l'indirizzo sulle chain selezionate, individua i voucher `ibc/...`, verifica se i canali sono aperti (`[READY]` / `[BLOCKED]`) e stampa i comandi `tx ibc-transfer` pronti all'uso.
- `hash <trace_path> <base_denom>` — Calcola l'hash ICS-20 `ibc/<SHA256>` (es. `hash transfer/channel-0 uatom`).
- `clear` — Pulisce lo schermo del terminale.

### Comandi specifici modalità **Browser**
- `convert <indirizzo> <prefisso>` — Converte un indirizzo Bech32 verso un altro prefisso chain (es. `convert luxa1... osmo`).
- `chains [--all]` — Elenca le chain attive o tutte le chain caricate dal Chain Registry.
- `export json` / `export csv` — Scarica il report completo dell'ultima scansione in formato JSON o CSV (Excel).

### Comandi specifici modalità **Server**
- `trace <ibc/HASH> <chain>` — Risolve `base_denom` e `trace_path` completi di un voucher direttamente dalla chain.
- `channel <chain> <channel-id>` — Controlla stato del canale (`STATE_OPEN` / `CLOSED`), counterparty e client IBC (`peer_chain`, `trusting_period`).
- `verify <txhash> <chain>` — Verifica se un pacchetto IBC è stato consegnato (`DELIVERED`), è in attesa del relayer (`SENT`) o è scaduto (`TIMED OUT`).
- `status` — Mostra lo stato del servizio terminale e della cache (senza esporre dati hardware o percorsi di sistema).

---

## 3. Sicurezza e Privacy

1. **Zero chiavi private sul server:** il terminale non chiede, non legge e non trasmette mai seed phrase o chiavi private. La firma delle transazioni avviene sempre e solo nel wallet dell'utente (`Spider Vault`, `Keplr`, `Cosmostation`).
2. **Nessuna shell esposta (`no-shell allowlist`):** il backend accetta esclusivamente i comandi elencati sopra, validati tramite regex rigorose (Bech32, `channel-N`, hex 64 char); nessun comando arbitrario di sistema può essere eseguito.
3. **Isolamento e Rate Limiting:**
   - Il processo gira con utente di sistema non privilegiato, directory codice in sola lettura (`ReadOnlyPaths`), `ProtectHome=yes` e `NoNewPrivileges=yes`.
   - Protezione anti-spam per IP (`15` comandi/min su `/api/exec`, max `2` scansioni simultanee).
4. **Proxy Anti-CORS (`/api/rpc/...`):** consente al browser di interrogare in sola lettura anche le chain che bloccano CORS, usando cache dedicata per ridurre latenza e traffico.
