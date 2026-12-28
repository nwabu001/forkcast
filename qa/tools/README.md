# QA tools

Scripts used for the internal test gate. They drive the real dashboard in Chromium.

```sh
npm i -D playwright axe-core && npx playwright install chromium
FORKCAST_DATA=/tmp/fc FORKCAST_MOCK_DELAY_MS=900 FORKCAST_PUBLIC_URL=http://localhost:8081 npm start &   # in another terminal
node qa/tools/qa.mjs qa/out                 # demo path ×3, keyboard, axe audit, slow + failed network
node qa/tools/shots.mjs qa/out http://localhost:8080 overview=/ new=/new repos=/repos   # screenshots at 1440 and 375 px
node qa/tools/video.mjs --site <replay address> --token <share token> --out media/demo   # narrated, captioned 1080p demo of a real forecast; more options in the file
node qa/tools/deck.mjs "$PWD/deck/slides.html" deck          # slides to PDF + PNG
```

`qa.mjs` and `deck.mjs` resolve `node_modules/axe-core` and paths relative to the current folder.
