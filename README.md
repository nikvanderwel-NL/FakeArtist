# Spellen

Verzameling lichtgewicht, Nederlandstalige webapps voor spelavonden. Elke app staat in een eigen map en heeft een eigen README met instructies.

| Map | App | Live |
| --- | --- | --- |
| [`fake-artist/`](fake-artist/) | Fake Artist – tekenspel zonder vaste spelleider | Google Cloud Run (service `fake-artist`) |

## Werkwijze

- Elke app is zelfstandig: eigen `package.json`, eigen `Dockerfile` en eigen tests.
- Lokaal starten en testen doe je vanuit de map van de app (zie de README daar).
- Uitrollen naar Cloud Run doe je vanuit de root van deze repository met `--source <map>`, bijvoorbeeld:

```powershell
gcloud run deploy fake-artist --source fake-artist --region europe-west4
```
