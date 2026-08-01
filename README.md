# ✝ Jesusfy

A playful, game-like Chrome extension. A tiny pixel-art Jesus watches over your
browsing: he tracks how long you spend on each website, gently steps in when
you've been on one too long, shares scripture from parchment scrolls, and fully
blocks adult sites.

**Everything is stored locally on your device** (`chrome.storage.local` — the
extension equivalent of localStorage). No servers, no network requests, no
analytics. Your time data and prayers never leave your machine.

## Install (Load Unpacked)

1. Open Chrome and go to `chrome://extensions`
2. Turn on **Developer mode** (top-right toggle)
3. Click **Load unpacked** and select this `jesusfy-extension` folder
4. Done — Jesus now walks among your tabs

> Note: whenever you reload/update the extension, tabs that were already open
> need a page refresh before tracking resumes on them.

## How it works

### Time tracking
While a tab is visible and focused, time is counted for that site (per day,
`www.` stripped). Data older than 14 days is pruned automatically.

A small parchment **timer chip** sits in the bottom-left of every tracked page
showing today's time on that site — it turns red once you're past the daily
limit. Double-click it to hide it until the next page load, or turn it off
for good with the **On-page timer** setting in the popup.

### The intervention
When a site passes the daily limit (default **1 minute** — raise it in the
popup once you're happy it works), pixel Jesus appears (drag him wherever you
like — his spot is remembered) and asks:

> *"Hey, looks like ur using this website for often, is this an issue for you?"* — **Yes / No**

- **No** → he leaves, and won't ask again until tomorrow.
- **Yes** → *"Should we start reminding you about me on this website?"*
  - **Yes** → the site becomes a **Reminder Site** and the Love Scroll appears
    right away.

### The Love Scroll
A full-page parchment: Jesus loves you — give your power to Him. There is a
message box to send Jesus a message (He acknowledges it, though He doesn't
reply — messages are saved to your local Prayer Journal). After a **10-second**
wait, you can continue.

### Reminder Sites
On these sites Jesus stays on the page and shares a scripture in a text bubble
every **2 minutes** (configurable). The Love Scroll reappears once per day by
default (configurable: every visit / once a day / never). Clicking links
within the site never re-triggers the scroll — a "visit" means arriving
fresh after 10+ minutes away from the site.

### The Shield (adult sites)
A built-in local blocklist (domains + hostname keywords, see `blocklist.js`)
plus any sites you block yourself. Blocked pages are stopped from loading and
covered by an impassable scroll — no continue button, only
**"Deliver me from temptation"**, which takes you away. You can add your own
blocked sites in the popup.

### Tips
- **Drag** Jesus by grabbing him.
- **Double-click** him to hide him until the next page load.

## Settings (click the toolbar icon)

| Setting | Default | Meaning |
|---|---|---|
| Companion enabled | on | Master switch for tracking & interventions |
| Daily limit | 1 min/day | Daily time before Jesus asks about a site |
| Scripture every | 2 min | Scripture bubble cadence on reminder sites |
| Reminder scroll appears | Once a day | Love Scroll frequency on reminder sites |
| Shield against adult sites | on | The hard block |
| On-page timer | on | The little time chip on every tracked page |
| Jesus size | Medium | How tall the companion stands (small / medium / large) |
| Timer corner | Bottom left | Which corner of the page holds the timer chip |

There's also a **Join the Discord** button at the bottom of the popup.

Plus: manage Reminder / Blocked / Ignored site lists, read or clear the Prayer
Journal, and see today's top sites at a glance (the list refreshes live while
the popup is open).

The **This Page** panel at the top explains, in plain words, what Jesus thinks
of the site you're currently on — minutes today, whether he already asked,
or why he's staying quiet — and the **Summon Jesus here** button calls him up
with his questions immediately, no waiting for the limit.

## Adding more scriptures

Edit `scriptures.js` and append entries (the included verses use the World
English Bible, a modern-English public-domain translation):

```js
{ ref: 'Psalm 23:1', text: 'The LORD is my shepherd; I shall lack nothing.' }
```

Jesus rotates through them in order and remembers where he left off.

## Testing quickly

The daily limit defaults to 1 minute: browse any site for a minute and the
intervention will begin. Visit a blocked domain to see the Shield — adding a
site to **Blocked Sites** blocks its open tabs instantly, no refresh needed.

If things look dead, open DevTools (F12) → Console: you should see a
`[Jesusfy] v1.1.0 watching <site>` line on every page. No line means the tab
predates the last extension reload — refresh it.

## Files

```
manifest.json    MV3 manifest — only permission is "storage"
content.js       Tracking, prompts, overlays, scriptures, drag (Shadow DOM UI)
blocklist.js     Built-in adult domain/keyword list
scriptures.js    The scriptures (add your own here)
popup.*          The parchment settings scroll
assets/          Pixel Jesus sprite
icons/           Extension icons
```
