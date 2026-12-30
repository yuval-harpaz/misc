# AI button for the map and the table

A visitor clicks "שאלו את הנתונים" on the map or the table and asks a question in Hebrew or English.

```
page (docs/ai_chat.js)  ->  Cloudflare Worker (worker.js)  ->  OpenRouter
        |                        holds the key, the instructions,
        |                        the model and the limits
        +-- counts on the public csv files
```

The AI does not count. It chooses filters, `ai_chat.js` counts on the csv, and the AI writes the answer. It can also offer
a button that filters the map or opens the table, or one that downloads the people as an Excel file. The file is built in the
browser from the csv (no library, `makeXlsx` in `ai_chat.js`), and has all the rows; the AI itself never gets more than 40.

A key in GitHub secrets would not work: secrets exist only while an Action runs, and a public page cannot use one without
showing it to everybody.

## Turning it on

You need a free Cloudflare account. Nothing keeps running on your computer.

1. On openrouter.ai create a **new key only for this**, with a small daily limit. That limit is what protects your money.
2. In this folder:

```
npx wrangler login                        # opens the browser
npx wrangler deploy                       # prints the address, https://oct7-ai.<name>.workers.dev
npx wrangler secret put OPENROUTER_KEY    # paste the new key
```

3. Put the address in `ENDPOINT` at the top of `docs/ai_chat.js`.
4. Commit and push misc. While `ENDPOINT` is empty there is no button.

The map is generated, so the script tag is also in `code/iron_swords_template.html` and `code/iron_swords_map.py` in the
alarms repo. Commit those too, or the next build of the map removes the button. The private maps do not get it.

To turn it off: empty `ENDPOINT` and push, or at once with `npx wrangler delete`.

## Changing things

- Model: `MODEL` in `wrangler.jsonc`, then `npx wrangler deploy`.
- What the AI is told: `INSTRUCTIONS` in `worker.js`. The Worker also reads the pushed
  `data/oct7database.md` of alarms for every question (kept 5 minutes), so a rule added there needs no deploy. A rule that
  needs a new filter must also be added to the tools here and to `docs/ai_chat.js`.

## Tests

```
node test/engine.test.js      # counting, against the numbers in oct7database.md (they change with the data)
python3 test/xlsx.test.py      # builds Excel files and compares them with the csv (needs openpyxl)
python3 test/near.test.py      # who was near whom, compared with a separate calculation from the map page
node test/worker.test.mjs     # what the Worker refuses
bash test/ask.sh              # real questions to the real model, key from ORout in ~/.profile
bash test/ask.sh "שאלה"
bash test/ask.sh browser /tmp/shots    # the local pages in headless Chrome, with screenshots
bash test/ask.sh bilingual    # 30 questions in Hebrew and in English, against the right numbers: about 10 minutes, 5 cents
bash test/ask.sh bilingual --only captivity    # some of them
```

## Limits and risks

- The Worker answers only calls from info.oct7database.com, and 20 a minute per visitor. A program can fake the first, and
  the second is approximate, so the daily limit of the key is the real protection. If it is abused, add Cloudflare
  Turnstile (free).
- The AI can misunderstand a question or word an answer badly. The panel says so.
- Questions go to OpenRouter and the model's company. The request asks for providers that do not keep data for training.
- A question about a community cannot be shown as a filtered map, because the map has no filter for places.
