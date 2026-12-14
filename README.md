# Used baby gear recall check

A small web prototype that checks secondhand baby gear (cribs, strollers, high chairs, car seats) against US government recall data before you buy it.

- **CPSC Recalls API** (`saferproducts.gov/RestWebServices/Recall`): searched by product name and by recall title.
- **NHTSA Recalls API** (`api.nhtsa.gov/recalls/recallsByVehicle`): searched when brand, model and year are all given.

Results are ranked by how well they match the words, brand and model number you typed, and each one shows the model numbers so you can compare them with the item's label. "No recall found" never means an item is safe.

## Run it

Needs Node 18 or later. No dependencies.

```sh
npm start        # http://localhost:3000
npm test         # unit tests with synthetic fixtures, no network
```

The browser talks only to this server, which calls the government APIs, so CORS doesn't matter.

## Status and open questions

- Verified against the live APIs on 2026-12-13. CPSC fields match the documented shape, with two surprises now handled: real records usually leave `Products[].Model` empty (the model number is often only in the description, e.g. "Product Model: BYL001"), and CPSC substring matching is punctuation-sensitive, so searches run spelling variants ("Rock n Play" and "Rock 'n Play" now return the same recalls).
- NHTSA's `recallsByVehicle` does **not** return child car seat recalls: it covers vehicles only, and child-seat brands (Graco, Chicco, Evenflo) answer HTTP 400, which the app now treats as an empty result rather than an error. Car seats still need a proper child-seat/equipment source; until then they are covered only as far as CPSC reaches. NHTSA dates arrive as DD/MM/YYYY and are normalized to ISO.
- openFDA (formula and baby food recalls) is planned but not wired in yet.
