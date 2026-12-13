# Fake Artist

Een snelle, lichtgewicht en mobielvriendelijke Nederlandstalige webapp om het tekenspel **Fake Artist** te spelen **zonder vaste spelleider (Quiz Master)** — zodat iedereen aan tafel mee kan tekenen!

Gebaseerd op en heropgebouwd vanuit [`alenros/fake-artist`](https://github.com/alenros/fake-artist), zonder zware Meteor- of MongoDB-installatie.

## Spelen en lokaal starten

Fake Artist draait samen met de andere spellen op de hoofdserver in de root van deze repository. Zie de [README in de root](../README.md) voor lokaal starten, tests, uitrollen naar Cloud Run en beveiliging.

- **Lokaal:** dubbelklik op `start.bat` (in deze map of in de root) en open `http://localhost:3000/fake-artist`.
- **Kamerlinks:** `/12345` (5 cijfers, direct onder de root zodat oude links en QR-codes blijven werken).
- **Feedback beheren:** `http://localhost:3000/feedback` (ook in `data/feedback.json` of als Excel-CSV).
- **Alleen Fake Artist starten** (zonder spelkeuze en 30 Seconds) kan ook: `cd fake-artist` en `node server.js`.

## Tests uitvoeren

```powershell
node --test fake-artist/test/app.test.js
```

## Belangrijkste verbeteringen t.o.v. het origineel
- **Geen dubbele spelers of verbroken kamers meer:** Elk tabblad bewaart een eigen `playerToken` in `sessionStorage` (zodat meerdere tabbladen/incognitovensters aparte spelers zijn), synchroniseert automatisch zodra een telefoon ontgrendelt (`visibilitychange`), en herkent bij handmatig terugkeren bestaande spelers met dezelfde naam om je eigen plek (inclusief rol en beurtvolgorde) over te nemen.
- **Anti-cheat op serverniveau:** De Fake Artist ontvangt het geheime woord nooit over het netwerk.
- **Beurten bijhouden zonder timer:** Iedereen zet 2 lijnen. Een grote knop onderaan het scherm ("Klaar! Beurt naar …") geeft de beurt door; iedereen mag erop tikken. Na 2 tekenrondes stopt de beurtbalk en volgt "3, 2, 1 — Wijs!". Of laat de app alleen een startspeler aanwijzen en bepaal de volgorde aan tafel.
- **Grappige avatars:** Elke speler krijgt een eigen, kleurrijke avatar (16 verschillende figuren); de Fake Artist ziet zijn eigen snor-avatar.
- **Puntentelling per kamer (optioneel):** Na elke ronde onthult de app het woord en de Fake Artist. Is de Fake Artist niet geraden of raadt hij het woord, dan krijgen de Fake Artist en een eventuele Quiz Master 2 punten. Is hij ontmaskerd en raadt hij het woord niet, dan krijgt iedereen die hem goed aanwees 1 punt. Overslaan kan ook.
- **Gemaakt voor mobiel:** Geen zoomen of horizontaal scrollen, grote tikknoppen en een vaste actiebalk onderaan.
- **100% Nederlands:** Zowel alle schermen en spelregels als een Nederlandse woordenlijst met 340+ goed tekenbare, ondubbelzinnige woorden in 16 categorieën.
- **Ingebouwd feedbacksysteem:** Spelers kunnen vanuit elk scherm suggesties, bugs of vreemde woorden melden; alle feedback belandt direct in `data/feedback.json` en op `/feedback`.
