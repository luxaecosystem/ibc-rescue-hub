<img width="1672" height="941" alt="ad" src="https://github.com/user-attachments/assets/a26d3d13-f775-495c-8594-3633369ee044" />

# ibc-rescue-hub
Open-source, non-custodial web app to trace, diagnose, and unwind stuck multi-hop IBC tokens across Cosmos chains (including luxa-1, Cosmos Hub, Osmosis, Celestia, Noble). 100% client-side.

## Python CLI Scanner & Report (`scripts/ibc_rescue_cli.py`)

Zero external dependencies (Python 3.9+ stdlib only):

```bash
# Scan an address across default Chain Registry chains and export JSON + CSV reports
python scripts/ibc_rescue_cli.py luxa1... --json report.json --csv report.csv

# Scan multiple addresses on specific chains
python scripts/ibc_rescue_cli.py cosmos1... osmo1... --chains cosmoshub,osmosis,luxa,celestia

# Run Python unit tests
python -m unittest discover -s scripts -v
```
