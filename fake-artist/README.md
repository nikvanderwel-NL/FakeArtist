# Fake Artist

Een snelle, lichtgewicht en mobielvriendelijke Nederlandstalige webapp om het tekenspel **Fake Artist** te spelen **zonder vaste spelleider (Quiz Master)** — zodat iedereen aan tafel mee kan tekenen!

Gebaseerd op en heropgebouwd vanuit [`alenros/fake-artist`](https://github.com/alenros/fake-artist), zonder zware Meteor- of MongoDB-installatie.

## Snel starten (lokaal testen)

Je hebt alleen **Node.js** nodig (geen `npm install` of externe database vereist). Voer de commando's hieronder uit in de map `fake-artist/`:

```powershell
cd fake-artist
node server.js
```

Of dubbelklik op **`start.bat`** in Windows Verkenner. Die start de server met `node --watch`, zodat codewijzigingen automatisch worden herladen (handig tijdens ontwikkelen; ook via `npm run dev`).

Open daarna in je browser:
- **Op deze pc:** `http://localhost:3000`
- **Met telefoons op hetzelfde wifi-netwerk:** gebruik het wifi-adres dat in de terminal verschijnt (bijv. `http://192.168.1.xx:3000`) of scan simpelweg de **QR-code** in de wachtkamer!
- **Feedback bekijken & verwerken:** `http://localhost:3000/feedback` (ook direct uit te lezen in `data/feedback.json` of te downloaden als Excel-CSV). Deze pagina is bewust niet meer gelinkt vanuit het spel.

Wil je een andere poort gebruiken?
```powershell
$env:PORT=4000; node server.js
```

## Tests uitvoeren

```powershell
node --test test/app.test.js
```

## Online zetten op Google Cloud Run

De app draait als één container op [Cloud Run](https://cloud.google.com/run). De `Dockerfile` in deze map is daarvoor klaar.

**Belangrijke instellingen (en waarom):**
- `--max-instances=1`: kamers staan in het geheugen van de server; met meerdere kopieën zien spelers elkaars kamer niet.
- `--concurrency=1000`: elke open WebSocket telt als een verzoek; de standaard (80) zou na 80 spelers blokkeren.
- `--timeout=3600`: WebSockets mogen tot 60 minuten open blijven (de app maakt daarna zelf opnieuw verbinding).
- `--session-affinity`: houdt een telefoon zoveel mogelijk bij dezelfde instantie.
- Cloud Storage-bucket op `/data`: daar komt `feedback.json`, zodat feedback bewaard blijft. Kamers staan bewust in `/tmp` (tijdelijk geheugen).

### Eenmalig instellen

Installeer de [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) en voer uit in PowerShell (pas `PROJECT_ID` en de bucketnaam aan):

```powershell
gcloud auth login
gcloud config set project PROJECT_ID
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com

# Bucket voor feedback (in Nederland)
gcloud storage buckets create gs://PROJECT_ID-fake-artist-data --location=europe-west4 --uniform-bucket-level-access

# Beheerderssleutel voor feedbackbeheer als geheim (kies een lange, willekeurige waarde)
$key = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
$key | gcloud secrets create fake-artist-admin-key --data-file=-
Write-Host "Bewaar deze sleutel veilig: $key"
```

Geef het standaard-serviceaccount van Cloud Run toegang tot de bucket en het geheim (zie de projectnummer met `gcloud projects describe PROJECT_ID --format="value(projectNumber)"`):

```powershell
$sa = "PROJECTNUMMER-compute@developer.gserviceaccount.com"
gcloud storage buckets add-iam-policy-binding gs://PROJECT_ID-fake-artist-data --member="serviceAccount:$sa" --role="roles/storage.objectAdmin"
gcloud secrets add-iam-policy-binding fake-artist-admin-key --member="serviceAccount:$sa" --role="roles/secretmanager.secretAccessor"
```

### Uitrollen

Vanuit de root van de repository (de app staat in de submap `fake-artist/`):

```powershell
gcloud run deploy fake-artist `
  --source fake-artist `
  --region europe-west4 `
  --allow-unauthenticated `
  --execution-environment gen2 `
  --max-instances 1 --min-instances 0 `
  --concurrency 1000 --timeout 3600 --session-affinity `
  --cpu 1 --memory 512Mi `
  --add-volume name=data,type=cloud-storage,bucket=PROJECT_ID-fake-artist-data `
  --add-volume-mount volume=data,mount-path=/data `
  --set-secrets ADMIN_KEY=fake-artist-admin-key:latest
```

Na afloop toont gcloud de URL (`https://fake-artist-….run.app`).

**Automatisch uitrollen bij elke push:** koppel in de Cloud Console bij je Cloud Run-service via *Continuous deployment / Connect repo* deze GitHub-repository (branch `main`, build type *Dockerfile*, Dockerfile-locatie `/fake-artist/Dockerfile`). Zet bij *Included files* `fake-artist/**`, zodat wijzigingen aan andere apps in deze repository Fake Artist niet opnieuw uitrollen. De instellingen hierboven blijven behouden.

Een nieuwe versie eerst veilig testen zonder dat spelers er last van hebben:

```powershell
gcloud run deploy fake-artist --source fake-artist --region europe-west4 --no-traffic --tag test
# test op de getoonde https://test---fake-artist-….run.app en zet hem daarna live:
gcloud run services update-traffic fake-artist --region europe-west4 --to-latest
```

**Kosten:** met `--min-instances 0` schaalt de service naar nul als niemand speelt; voor een paar spelavonden per maand blijf je doorgaans binnen het gratis tegoed van Cloud Run. Controleer de actuele prijzen op de site van Google. Na een stille periode duurt het eerste openen een paar seconden (koude start); met `--min-instances 1` voorkom je dat, maar dan betaal je een paar euro per maand.

## Beveiliging

- **Beheerderssleutel:** de feedback-API vraagt in de cloud de header `X-Admin-Key` met de waarde van `ADMIN_KEY` (vergeleken in constante tijd). Een sleutel in de URL werkt niet, zodat hij niet in logs belandt. Lokaal op je eigen pc werkt beheer zonder sleutel; op Cloud Run is dat uitgeschakeld.
  - *Let op:* de beheerpagina `/feedback` is in de cloud nog afgeschermd en daardoor nog niet te openen in de browser. De feedback staat veilig in de bucket (`feedback.json`) en is daar te downloaden.
- **Rate limits per IP:** op kamers aanmaken, deelnemen, mislukte kamercodes (tegen raden), feedback, QR-codes en mislukte beheerpogingen. Spelers op hetzelfde wifi delen één publiek IP; de limieten zijn daarop ruim gekozen.
- **Security-headers:** strikte Content-Security-Policy (geen inline scripts), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer` (kamercodes lekken niet via links) en HSTS achter HTTPS.
- **Limieten:** maximaal 1000 actieve kamers, 20 spelers per kamer, 64 KB per verzoek en 5000 feedbackberichten.
- **CSV-export:** spelersinvoer die met `=`, `+`, `-` of `@` begint wordt onschadelijk gemaakt voor Excel.
- **Geen persoonsgegevens in git:** de map `data/` staat in `.gitignore`.
- **Anti-cheat:** de Fake Artist ontvangt het geheime woord nooit over het netwerk.

Instelbare omgevingsvariabelen: `PORT`, `DATA_DIR`, `ROOMS_SNAPSHOT_PATH`, `ADMIN_KEY`, `TRUST_PROXY` (`true` achter een eigen proxy) en `ALLOW_LOCAL_ADMIN` (`false` om lokaal beheer zonder sleutel uit te zetten).

## Belangrijkste verbeteringen t.o.v. het origineel
- **Geen dubbele spelers of verbroken kamers meer:** Elk tabblad bewaart een eigen `playerToken` in `sessionStorage` (zodat meerdere tabbladen/incognitovensters aparte spelers zijn), synchroniseert automatisch zodra een telefoon ontgrendelt (`visibilitychange`), en herkent bij handmatig terugkeren bestaande spelers met dezelfde naam om je eigen plek (inclusief rol en beurtvolgorde) over te nemen.
- **Anti-cheat op serverniveau:** De Fake Artist ontvangt het geheime woord nooit over het netwerk.
- **Beurten bijhouden zonder timer:** Iedereen zet 2 lijnen. Een grote knop onderaan het scherm ("Klaar! Beurt naar …") geeft de beurt door; iedereen mag erop tikken. Na 2 tekenrondes stopt de beurtbalk en volgt "3, 2, 1 — Wijs!". Of laat de app alleen een startspeler aanwijzen en bepaal de volgorde aan tafel.
- **Grappige avatars:** Elke speler krijgt een eigen, kleurrijke avatar (16 verschillende figuren); de Fake Artist ziet zijn eigen snor-avatar.
- **Puntentelling per kamer (optioneel):** Na elke ronde onthult de app het woord en de Fake Artist. Is de Fake Artist niet geraden of raadt hij het woord, dan krijgen de Fake Artist en een eventuele Quiz Master 2 punten. Is hij ontmaskerd en raadt hij het woord niet, dan krijgt iedereen die hem goed aanwees 1 punt. Overslaan kan ook.
- **Gemaakt voor mobiel:** Geen zoomen of horizontaal scrollen, grote tikknoppen en een vaste actiebalk onderaan.
- **100% Nederlands:** Zowel alle schermen en spelregels als een Nederlandse woordenlijst met 340+ goed tekenbare, ondubbelzinnige woorden in 16 categorieën.
- **Ingebouwd feedbacksysteem:** Spelers kunnen vanuit elk scherm suggesties, bugs of vreemde woorden melden; alle feedback belandt direct in `data/feedback.json` en op `/feedback`.
