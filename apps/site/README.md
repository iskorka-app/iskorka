# Site

The website of Iskorka, served at iskorka.app: the landing page, the Features page and the install script.

It is plain files with no dependencies. The one thing filled in when it is published is the latest release's version
and date (see Hosting). The folder has no `package.json` on purpose: it is not a
pnpm workspace package and does not touch the lockfile.

## What is here

| Path | What |
|---|---|
| `public/index.html` | The landing page |
| `public/features.html` | Features: a row per feature, text and a real screenshot on alternating sides; the editor's smaller parts as short text; then the themes, light and dark tiles on both sides of the text; then what is planned, on a dark band marked Soon |
| `public/styles.css` | All styles: the brand's colours, type and shapes |
| `public/site.js` | The hero spark after its CSS intro, the "Two ecosystems" carousel, and the Copy button of the install command |
| `public/fonts/` | Space Grotesk, Instrument Sans, JetBrains Mono as WOFF2, each with its SIL Open Font License text |
| `public/images/` | Real screenshots of the app; `slide-ts`, `slide-ex` and `slide-gleam` are the last frames of the videos, used as their posters; `features/` holds the Features page's |
| `public/videos/` | Real recordings of the app for the carousel, each as MP4 (H.264) and WebM (VP9); `features/` holds the Features page's |
| `public/favicon.svg`, `favicon-32.png`, `apple-touch-icon.png` | Made from the app icon |
| `public/og.png` | The link preview card (`og:image`), 1200 × 630, rendered from `cards/card.html` |
| `cards/card.html` | The card's source: the landing's headline and the hero spark at rest over the last frame of the TypeScript recording; not served |
| `cards/banner.html` | The README banner's source, light and dark: the landing's hero with its screenshot; not served |
| `scripts/render-cards.mjs` | Renders the cards: `public/og.png`, and the banners into `.github/` at the repository root |
| `scripts/serve.mjs` | Local preview server, nothing cached |
| `scripts/stamp-release.mjs` | Writes the latest release's version and date into the pages; the site workflow runs it |
| `scripts/check.mjs` | Headless check of the page |
| `public/install.sh` | Installs the macOS app from the latest GitHub release |
| `scripts/check-install.sh` | Checks `install.sh` against a fake app and a fake release |

## Run it locally

On a port of its own (check it is free first):

```bash
lsof -i :23471
node apps/site/scripts/serve.mjs 23471
# open http://127.0.0.1:23471
```

`serve.mjs` tells the browser not to cache anything, so a reload shows what is on disk. Pictures and videos are
retaken under the same names, and with another static server (Python's `http.server`) the browser keeps showing the
old ones; a hard reload does not even refetch the recordings, which load only once scrolled near.

Stop the server with Ctrl+C when done.

The line with the latest release is empty and hidden in `public/`. To see it, fill it in a copy and serve the copy:

```bash
rm -rf /tmp/site-preview && cp -R apps/site/public /tmp/site-preview
node apps/site/scripts/stamp-release.mjs /tmp/site-preview
node apps/site/scripts/serve.mjs 23471 /tmp/site-preview
```

## Check it

```bash
node apps/site/scripts/check.mjs apps/desktop /tmp/site-shots
```

It serves `public/` on a port the OS picks, `/features` as `features.html` like GitHub Pages, and opens each page, the landing and Features, in headless Chromium at
1280, 768 and 375 px. It checks that the fonts load, that no request leaves the machine, that there is no horizontal
scroll and no page error, that every image decodes, that the install command is right and not cut off, and that
every link to the site's files loads, links to a page by its address without `.html`, and every `#part` it points to
exists. The link preview tags must point at the domain of the install command, `og:url` must be the page's address
without `.html` and match its canonical link, and `og.png` must be a PNG of the size they declare. The line with the
latest release must be empty and hidden, or name a version, link to its notes and read the same on both pages. Then it clicks Copy and checks the
whole command was copied, into a stub, so no clipboard is touched, and that `install.sh` is served. Then the
carousel: every video and each of its sources loads at 1200 × 934 with its poster, its bar lasts as long as the
video, the active one plays, a click starts another one, and the end of a bar moves on to the next slide. Then the
Features page's recordings: each keeps its row's height before it loads, its poster and both sources match the size
it declares, it is a muted loop, and one plays once scrolled to and pauses once scrolled away. With reduced motion no
video loads or plays, on either page. Screenshots go to the folder you pass. Playwright comes from the desktop app,
so run `pnpm install` first. Set `SHELL_EXE` to Playwright's `chrome-headless-shell` to use it instead of the full
Chromium.

## Install script

The app is not notarized: there is no Apple Developer ID yet. A zip downloaded in a browser gets the quarantine
flag, and macOS then blocks the app until the user clicks Open Anyway in System Settings. `curl` sets no
quarantine flag, so the hero offers one command with a Copy button, and the line "DMG: working on it". The script
itself never touches the flag:

```bash
curl -fsSL https://iskorka.app/install.sh | sh
```

The script picks the zip electron-builder makes for the Mac's architecture from the latest GitHub release, checks it
against the SHA-256 GitHub publishes, and puts the app in `/Applications` (`~/Applications` when that is not
writable). It stops if the app is running. Running it again updates the app: an unsigned app gets no auto-update.
Options are environment variables, listed in its header.

It installs `Iskorka.app`, named by `productName` in `apps/desktop/package.json`, from the releases of
`iskorka-app/iskorka`. On Windows and Linux it stops and names the latest release's page, where the installer, the
AppImage and the `.deb` are; the line under the command links there too.

"Read the script" next to the command links to `install.sh`. The host must serve it as `text/plain`, or the
browser downloads it instead of showing it; check what the chosen host does with `.sh`.

```bash
sh apps/site/scripts/check-install.sh
```

The check runs the installer in `sh` and `dash` against a tiny fake bundle and a release JSON read through `file://`.
It never writes to `/Applications` and starts no app. To try a real build, zip it with
`ditto -c -k --keepParent Iskorka.app Iskorka-0.1.0-arm64-mac.zip`, and point `ISKORKA_ZIP` at the zip and
`ISKORKA_INSTALL_DIR` at a temporary folder.

## How the page moves

- **The hero spark** draws itself, ignites and throws small sparks once, in CSS. Then `site.js` keeps it sparking
  now and then: at most 7 sparks at a time, a flare every 8–12 s.
- **The carousel** in "Two ecosystems" shows a recording of the app typing TypeScript, Elixir and Gleam, and a
  screenshot of JavaScript in Browser. A video slide stays as long as its video runs: `site.js` reads the length
  from the file and gives it to the bar. The screenshot stays 5 s. The language tags are its buttons, and the bar on
  the active one shows the time left. The videos start loading only when the block comes within 600 px.
- **The Features page's recordings** loop while at least half of one is on screen. Each loads only when it comes
  within 600 px.
- All of them wait while they are off screen or the tab is hidden. While the pointer or the focus is on the carousel, its
  bar waits but the video plays on, so a clicked language plays from the top and then stays.
- Under `prefers-reduced-motion` the spark is a still picture, no video loads or plays (each shows its last frame),
  and the carousel moves only when a tag is clicked.
- Below 960 px there is no room next to the headline, so the spark is hidden.

## Screenshots and videos

The screenshots and videos are real ones from the app, never mock-ups. They use the Ayu Dark theme with 16 px code
and were made headless in an invisible window with a throwaway profile, the editor unfocused for stills so it marks
no other uses of the word under the caret:

- the carousel's videos: TypeScript in Node, Elixir, and Gleam on the BEAM, typed line by line, each value waited
  for. A 720 × 560 window at 2×, scaled to 1200 × 934, about 34 s each: H.264 MP4 (`-crf 26`, faststart) first for
  Safari and most browsers, VP9 WebM (`-crf 38`) for browsers without H.264. The poster is the last frame as WebP;
- the carousel's screenshot: JavaScript in Browser with its page (a recording does not include the page). Its code
  asks for the dark colour scheme, as a page shown beside a dark editor would, so the page is dark too; the Features
  page's Browser row does the same. The same
  window, saved as WebP 1200 px wide (`cwebp -q 84 -resize 1200 0`);
- the hero: a 1280 × 800 window at 2×, its top 760 px kept (`cwebp -q 84 -crop 0 0 2560 760`);
- the Features page: every row from a window 800 px wide at 2×, so code reads at one size down the page, cut below
  the last line, value or panel worth showing, saved 1200 px wide. The window is 560 px high; the inspector, the
  loop guard and Browser dock their panel at the bottom, so they use 400–420 px and no picture is much taller than
  its text. The Browser shot draws its page in, like the carousel's. Gleam is two windows, one per target; its
  completion list is opened with the caret inside a name of finished code, so the line keeps its value. Six
  themes as 520 × 230 windows, 800 px wide. The Elixir and Gleam · BEAM shots need Elixir installed;
- the Features page's recordings: eight rows show the shot being made,
  code typed, panels clicked, values arriving (`//?`, logpoints, the inspector, errors, async, the loop guard,
  environment variables, npm). Each starts from the row's code or part of it and ends in the row's state, so its
  last frame is the poster and the row's still, at the same size. The screencast has no cursor: in the clips with
  clicks a drawn pointer follows the mouse. Encoded like the carousel's but cropped at the shot's height and scaled
  to 1200 px wide, to an even height. Output modes, Browser, the working folder, Elixir and Gleam stay screenshots:
  nothing in them moves, and the recording would leave out Browser's page.

The app has no title bar of its own: macOS draws the window buttons inside its tab strip, and no screenshot or
recording captures them. The page draws them back there, three grey circles as on an inactive window
(`.window::before` in `styles.css`, scaled by the window's `--app-width`), instead of a bar above the picture.

The scripts that drive the app and encode the videos are kept outside this repository. The host must answer Range
requests, as static hosts do: Safari plays no video without them.

To add a slide, add one more `button.tag` with the next `data-slide` and one more `img.slide` or `video.slide` to
`index.html`. A video needs `muted playsinline preload="none"`, a poster, and its MP4 and WebM sources, in that order.

## Link preview and README banner

Messengers and social sites show `public/og.png` with a link to either page; the repository's social preview on
GitHub is the same picture, uploaded by hand in Settings → General (there is no API for it). The README opens with a
banner, `.github/banner-light.png` or `.github/banner-dark.png` by the reader's GitHub theme: the landing's hero
with the hero screenshot, 1600 × 900 at twice the pixels, on a card with rounded corners. All three are rendered from
`cards/`, so they use the site's font and real pictures of the app:

```bash
node apps/site/scripts/render-cards.mjs apps/desktop
```

Run it again after changing a card, the headline, the mark, `images/slide-ts.webp` or `images/hero.webp`. With
`pngquant` on the PATH the banners come out about a third of their size. After a new og.png, upload it to the
social preview again. GitHub caches README pictures for a while, so a retaken banner may show late.

## Hosting

GitHub Pages, from `.github/workflows/site.yml`: every push to main that changes `public/` runs the check (see Check it) in
headless Chromium on Linux, then publishes `public/`. Run it by hand from the Actions tab to publish again.

- Before the check it runs `stamp-release.mjs`, which fills the pages' `data-latest-release` line from the latest
  published release. Do not type a version there: in the repository the line stays empty. If GitHub does not answer,
  the run fails and the site stays as it was.
- Publishing a release starts it too, through `.github/workflows/site-release.yml`.

- The domain is set in the repository's Pages settings (a workflow deploy ignores a `CNAME` file), and the
  organization's Pages settings verify it.
- Its DNS is at Cloudflare: A and AAAA records of `iskorka.app` point at GitHub Pages, `www` is a CNAME to
  `iskorka-app.github.io`. All of them are DNS only: behind Cloudflare's proxy, GitHub cannot issue the certificate,
  and an `.app` domain opens only over HTTPS.
- Pages have addresses without `.html`: `iskorka.app/features` is `features.html`, as GitHub Pages serves it (so does
  `serve.mjs`). Links between the pages, `og:url` and `<link rel="canonical">` use that address, and the landing is
  `/`; the check fails on a link to a `.html` address. A new page `foo.html` is linked as `/foo`. The old
  `features.html` address still opens, since links to it are already out there.

## Before launch

- The install command needs the release (see Install script). "DMG: working on it" stays in the
  hero and the footer until the app is notarized.
- `og:url` and `og:image` are absolute links to `https://iskorka.app/`; if the domain changes, change them with the
  install command (the check holds them to the same domain).
