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

- The API calls have only been tested against synthetic fixtures shaped like the documented responses. Run a few real searches first to confirm the fields.
- It's not yet confirmed whether NHTSA's `recallsByVehicle` returns child car seat recalls. If not, car seats need another source.
- openFDA (formula and baby food recalls) is planned but not wired in yet.
