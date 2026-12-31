# j-play-live

Play archived *Jeopardy!* games live on [J! Archive](https://j-archive.com): the host reads
each clue aloud, you ring in against the original contestants, and you answer by voice.
Built on top of **j-play 1.4.0** by Wayne Davison (the original "review" mode is still there).

## Try it

Add it from the [Chrome Web Store](https://chromewebstore.google.com/detail/knmdbebngmkekoeoaoekogeaipinklnp).
**https://jmckee1727.github.io/j-play-live/** (`index.html`) is the page to send people to: it links the
store, and it is where challenge links (`#challenge=game~name~score~coryat`) and lobby invites
(`#join=CODE~game`) land, so a friend without the extension gets both the install button and the game. `#daily`, at the end of a shared daily result, opens today's game (`daily.js`: the date picks it, no server). A challenge from a short game (one round and the final) ends in `~s`.

## Install (unpacked)

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this folder (`j-play-live`).
4. If the original **j-play** extension is also installed, turn it off — both would otherwise
   run on the same pages.
5. Open any game on J! Archive (for example `https://j-archive.com/showgame.php?game_id=9537`)
   and click the **Play Live** button that appears above the board. (Loading it for the first time also
   opens `welcome.html`, whose button opens that game ready to start.)

After editing any file here, click the reload icon on the extension's card in
`chrome://extensions` and reload the J! Archive tab.

## The studio voice

The host can speak with a natural neural voice that runs entirely on your computer: Kokoro-82M
(open source, Apache 2.0), executed in the browser with ONNX Runtime on the graphics processor
(WebGPU) or the CPU (WebAssembly). It's a one-time download from Hugging Face (about 326 MB for
the GPU build, 92 MB for the CPU build), cached by the browser; after that nothing leaves the
machine. On the first screen, once you've played a game, **Get a better host voice** downloads the voice and the studio ear together
(the separate controls are in Settings, under **Sound** and **Answering**, where they are called the natural voice and
"This computer"). With WebGPU a clue is synthesized in well under its own length;
on the CPU the game synthesizes the round's clues ahead of time so play stays smooth. If the
studio voice is off, not downloaded, or fails, the system voice is used automatically. The
contestants get studio voices of their own (distinct from the host's, matched to a guess at
their gender from the first name; each voice is a 0.5 MB file fetched once and cached) — or
system voices, under **Advanced** in Settings.

Pieces: `offscreen/tts.js` runs the model in a hidden extension page; `background.js` relays
messages; `neural.js` (`JPNeural`) is the game page's client with the prefetch queue and
playback; `vendor/` holds the engine (see `vendor/NOTICE.txt` for licenses).

## The studio ear

Speech recognition can run on your computer too: OpenAI's Whisper (the English-only "base" model,
about 210 MB for the GPU build or 80 MB for the CPU build; a "small" model is offered for better
results on names), executed by ONNX Runtime in the same hidden extension page as the voice. It is
the same every time, doesn't depend on Google's speech service, and nothing you say leaves the
machine. In Settings, under **Answering**, choose **This computer** and download it; it loads with each
game. Whichever recognizer is in use, the game only *listens* when it's your turn to speak: after
you ring in (in Final Jeopardy! too), while you pick clues by voice on your own board, and while
you wager on your Daily Double; never while someone else has the clue. The studio ear is told what
the clue expects — the category and the correct response go in as Whisper's "previous text" — so
it spells a response the way the archive does ("Ceres", not "series"; "Gauss", not "Gels"); it
doesn't put words in your mouth: silence stays silence and a different response comes out as what
it was (`test/ear/prompt_test*.js` check both). The first phrase with
something in it is your response and is judged on the spot, right or wrong; a bare "What is…" or
an "um" isn't a response yet, so listening continues. The **Microphone** setting decides what
happens to the device in between: *on for the whole game* (the default) holds the stream open from
the first clue to the end, so the input never starts and stops mid-game — which is what makes
headphones hiccup — with audio outside your turns discarded at once; *on only while the game
listens* opens and releases it around each turn, so the mic light is off between turns; *off*
means you type your responses.

**Microphone** (Settings) chooses which mic the studio ear opens. *Automatic* takes the system
default, except when that's a Bluetooth headset and there's a built-in mic: then the built-in one,
because opening a headset's own microphone drops it into its low-quality call mode — which is the
"the sound changes while the game listens" effect with AirPods. With headphones on, echo
cancellation is also left off (the sound can't reach the mic, and engaging it can reconfigure the
output for a moment). **Playback** routes the game's own sounds — the studio voice, effects, music —
to a chosen output; a system voice always follows the system default. Chrome's built-in recognizer
always uses the system default microphone (System Settings → Sound → Input), so the choice above
applies to the studio ear only.

The studio ear cuts the feed into utterances with a simple energy detector, watches the feed while
it's open, and reopens the mic if the stream goes dead (a Mac with AirPods can do that). Chrome's
built-in recognizer remains available as the other option and is used automatically until the
studio ear is downloaded. **Mic log** in the same section shows what the recognizer and the
microphone did on recent clues (which device, why, and whether it was reopened), which is the
first thing to look at if answers aren't being heard.

Pieces: `offscreen/ear.js` runs Whisper (through `vendor/transformers.min.js`); `ear.js` (`JPEar`)
captures the microphone on the game page and cuts it into utterances; `JPAudio.listen` routes to it
when it is loaded.

## First run

* On the setup screen click **Test microphone** once. Besides what it heard, it reports which input
  device Chrome is using and how loud you come in; if the level is low, the fix is in **System
  Settings → Sound → Input** (pick the right microphone, raise Input volume) — the game can't turn
  the mic up itself. Chrome will ask to allow the microphone
  for `j-archive.com`; allow it. (Speech recognition in Chrome is processed by Google's speech
  service, so audio leaves your machine while the mic is listening.)
* Click **Test** next to the host voice to hear it. Any voice installed on your Mac is
  available. The default macOS voices are only the "compact" builds; the free **Enhanced** and
  **Premium** voices are a large step up and run locally with no lag: System Settings →
  Accessibility → Spoken Content → System Voice → Manage Voices…, then download **Tom**,
  **Evan** or **Nathan** (English US, Enhanced) or **Alex**. Restart Chrome; the game picks the
  best installed voice automatically.
* Start on **Easy** (contestants ring in about a second and a half after the lights; Medium is half a second, Hard 0.3 s, Champion 0.2 s — real contestants are in that range).
* **Media clues** — clues built on a picture, audio or video file. Each file is probed once when the clue comes up; what the archive has is shown with the clue (a picture stays up while the clue is read, audio plays with the reading, a video plays right after it), and what it lacks gets one note. When the media is missing, the contestants (who had it on TV) get **half credit** for their responses by default, right or wrong — or none, or full, under **Clues with a missing picture**, Advanced, in Settings; your own responses always count in full. When the media is there, everyone scores as on TV.

## How to play

| Key | Action |
| --- | --- |
| `Space` (configurable) or a mouse click anywhere | Ring in. Before the lights = locked out for a moment. When the game is waiting for you, the same key/click moves on. With several players, each has their own key (see **Playing together**). |
| `Enter` | Lock in a typed response or a wager (also moves on). A Daily Double wager can be spoken instead ("twelve hundred", "the maximum", "true Daily Double" — which wagers everything you have, so a right response doubles your money; the round's maximum can be more, and with nothing to double the phrase is ignored); a Final Jeopardy! wager is typed. Clicks outside the wager box confirm nothing. |
| `Space` or a click during the Final Jeopardy! music | Ring in to respond: the music ducks, the mic opens, and your first phrase is locked in. (Typing works throughout; with the box empty, Space rings in.) |
| `y` / `n` | Overrule the judge on your last response (until the next clue). The correct response is shown after every verdict, right or wrong, so you can check the call and learn the exact wording. The money, the rebound and control of the board all follow. Online, the same keys call a vote (`y`: I was right; `n`: challenge a ruling) or cast your ballot on one. |
| **Rewind** (pause menu) | Every clue played so far, in order. Go back to the moment before any of them: that clue and everything after it are played again with the board, the money and control as they were; your responses from that point are cleared. |
| **Edit results** (pause menu) | Every response of yours, each with Right / No response / Wrong. Change one and the money follows: yours, and that of anyone who rang in after you on that clue (mark yourself right and the rebound never happened; mark yourself wrong and it plays out as broadcast). The ring-in order and control of the board stay as they happened. |
| a click, the buzz key or `Enter` during any line of dialogue | Skips the rest of that line (the clue reading itself excepted — a click then is a buzz). |
| `Esc` or the Pause button | Freeze everything: the buzzer race, the answer clock, the host's voice, the timer bar. Opening Settings pauses too. |
| click a clue, or say it | Pick it, when you have control of the board: "Science for 600", "Shakespeare, 400", "same category for 800" (voice picking is on when you answer by voice) |

The contestants "know" exactly what they knew in the broadcast: anyone who responded to a
clue on TV tries to ring in at a randomized reaction time set by the difficulty (log-normal: the
median is what the difficulty says, with a long right tail for clues they're unsure of), in the same
order as on TV. When a contestant has control they pick the clue that was actually picked next in the broadcast. If you beat them and answer correctly, the game diverges from the broadcast
from there (you keep control, their scores don't get that money, and so on). When a contestant
lands on a Daily Double they wager sensibly for their position and get the archived result; you
wager yourself when you land on one. In Final Jeopardy! the contestants wager the way a
game-theory-savvy player would, based on the live standings (you included), and their responses
are the archived ones. The category is shown across the top of every clue. Playing alone, once
you've missed a clue, the contestants still to respond to it ring in within a second (at any
difficulty), so the rest of the clue doesn't drag.

**Meet the contestants.** Before the first round the host introduces everyone, the way the show's
announcer does: the challengers in podium order, then the returning champion with their winnings
("And our returning champion, ... whose 1-day cash winnings total $20,800... Mark Ramirez!"). While
you're on a win streak (you won your last finished game, or several in a row, whichever games they
were, hopping around the archive or not), *you* are the returning champion: you stand at the first
podium, the show's contestants sit to your right in their own order (their champion right next to
you), the host introduces you last with your streak's winnings, and you start the game. Lose a game
and the title goes back to the show's champion. Switch the introductions off with **Introductions**
in Settings (the seating still follows the streak). With several people at one keyboard, or online,
the show's champion keeps the title, and online games skip the introductions.

## Files

| File | What it does |
| --- | --- |
| `manifest.json` | Extension manifest (MV3). The game runs on `j-archive.com/showgame*` pages; `played.js` on every `j-archive.com` page. |
| `played.js`, `played.css` | `JPPlayed`: the games you've finished (extension storage), the `✓` marks on the archive's lists, the note on a played game's page and the "pick up where you left off" panel. |
| `ghost.js` | `JPGhost`: a finished game as 123 characters (ring-in times, right or wrong, wagers), and what its player does when it is played against. |
| `online.js` | `JPOnline`: accounts (Supabase Auth), the cloud copy of your results, lobbies, the matchmaking queue, the leaderboard, and the room channel (broadcast + presence + a clock synced to the host). The game glue itself is the "online play" section of `live.js`. |
| `vendor/supabase.js` | supabase-js (MIT), the service client. Loaded on game pages; nothing runs until you sign in. |
| `archive.js` | The original j-play code: scrapes the page into `clues[]` (indexed by broadcast order), parses responses, and provides the review mode. Small additions are marked `j-play-live`. |
| `clock.js` | `JPClock`: a pausable game clock. Every game timer runs on it, which is what makes Pause freeze the game mid-clue. |
| `audio.js` | `JPAudio`: text-to-speech (`speak`), sound effects (`play`, with `sounds/` overrides), speech recognition (`listen`). |
| `judge.js` | `JPJudge`: decides whether your response matches the archive's correct response — "what is" optional, articles ignored, surnames accepted, typos forgiven, and homophones heard the recognizer's way ("low" for lo, "Shawn" for Sean) folded by sound and by a table of the irregular ones. |
| `test/` | The test rigs: `harness.js` plays whole games in jsdom (several modes), `online/local/stack.js` runs a throwaway copy of the online service in Docker and `online/local_game.js` plays whole online games on it with connections dropped in the middle, `online/e2e_online.js` runs three browsers against the live service, `ear/prompt_test*.js` measure the studio ear's prompting. `npm install` in `test/`, then `./fetch_fixture.sh`. |
| `interpret.js` | `JPInterpret`: reads a clue like a contestant to phrase the response ("Who is" / "Who are" / "What is" / "What are"), from the noun after "this", pronouns, the category and plurality. |
| `reader.js` | `JPReader`: makes archive text speakable — abbreviations ("cont. U.S.", "pres."), Roman numerals ("Henry VIII"), decades ("the '60s"), dashes, ALL-CAPS categories, bracketed asides. |
| `wagers.js` | `JPWagers`: how the contestants wager. Final Jeopardy! uses the standard game theory (leader shores up or keeps a lock, second place beats the leader by $1 / covers / goes all in, everyone else all in); Daily Doubles use a sensible heuristic. The reasoning is shown at the reveal. |
| `names.js` | `JPNames`: first names by gender (from public-domain U.S. birth records), used to give each contestant a fitting voice. |
| `ear.js` | `JPEar`: the studio ear's client — microphone capture, utterance detection, and the same `listen()` shape as Chrome's recognizer. |
| `neural.js` | `JPNeural`: client for the studio voice — capability check, download, prefetch queue, WebAudio playback. |
| `background.js`, `offscreen/` | Service worker and the hidden page that runs the speech models (`tts.js` the voice, `ear.js` the ear). |
| `vendor/` | The bundled engines (kokoro-js, transformers.js, ONNX Runtime Web) and licenses. |
| `store/`, `PUBLISHING.md`, `build.sh` | Chrome Web Store listing text, privacy policy, publishing steps and the packaging script. |
| `live.js` | The live game: setup screen, board, buzzer race, answering, Daily Doubles, Final Jeopardy!, scoring. |
| `live.css` | Styling for the live overlay. |
| `stylecontent.css` | Original j-play styling for the review mode. |
| `sounds/` | Optional sound files (see below). |

## Playing together (offline multiplayer)

On the first screen, press **Play with people** and, under **Players at this computer**, choose **2** or **3**. Each person gets a name
and a ring-in key — click the key button and press any key (`y`, `n`, `Enter` and `Esc` are taken
by the game) — and one of you can ring in with the mouse as well. **Play against the archive's
contestants too** is on by default, so a game can have up to six podiums; switch it off and it's
just the people at the keyboard, every clue yours to fight over. You all share the one screen,
keyboard and microphone: whoever wins the buzz answers out loud (or types), a miss lets the others
ring in, whoever is right picks the next clue and plays the Daily Doubles they land on, and in Final
Jeopardy! everyone wagers in turn (the others look away), thinks through the music together, then
responds in turn. Every player gets their own saved game, and their own stats under **High scores**.

## Online play (accounts, lobbies, ranked matches)

Sign in (or create an account: a display name, an email and a password — nothing is ever sent
to the email) from the box at the top of the setup screen, and the same box offers:

* **Create a lobby** — plays this page's game with your settings (contestants on or off, speed,
  timing) for two or three of you. Friends join with the six-letter code (Join on their own setup
  screen) or the invite link; the host starts it.
* **Ranked match** and **Unrated match** — a queue. When three players are waiting, the service
  picks an archive game none of you has finished and sends everyone to its page; the game starts
  when all three have arrived (a ranked match with a no-show is called off). No archive
  contestants: the three of you fight over every clue, with the same timing for everyone (6 s to
  ring in, 8 s to respond). Ranked games move your **rating** (Elo by finishing place; everyone
  starts at 1200) and your **average Coryat** in ranked play; the **Leaderboard** shows both.
  While you wait you can **play this page's game**: you keep your place in line, and a match that
  turns up asks before it interrupts and opens in a tab of its own. If someone says no or never
  arrives, the others go straight back in line.
* **Saved games** — play against someone who isn't online. *Challenge a friend* on the final screen
  copies a link that carries your whole game: your friend plays the same board with you at a podium,
  ringing in when you did and right where you were right (`ghost.js`; 123 characters, no account, no
  server). With an account you can offer your finished games to other players too, once the service
  has `supabase/proposed/05-saved-games.sql`: *Play a saved game* finds one you haven't played, and
  its player hears how it went. Where somebody beat them to a clue that day, how often they were
  right in the rest of the game decides.
* **Match hour** — Sundays, 8 PM Eastern, shown in your own time with a link that puts it in your
  calendar: one hour a week when everyone who wants a match looks for one.
* Your results — scores, Coryat, which games you've played — are kept with the account, so the
  matchmaking never repeats a game and your ✓ marks follow you to another computer. **Delete
  account** removes all of it.

How it works: every player's browser has the archive page, so the service never sees the
archive's data — only what decides the game travels between players (who rang in first, what
they said or typed, the picks, the wagers), over a private realtime channel. Everyone reads the
clue with their own voice; the lights come on for all at one moment named by the game's host
once every client is done reading, and ring-ins carry the time since that moment (clocks are
synced to the host's when you join). The host arbitrates the buzzer race — the earliest ring-in
within a short grace wins — speaks for a player who has gone quiet (a pick or a response is
forced after a timeout), and reports the finished game; the service writes results and ratings.
An online game can't be paused or rewound; leaving it lets the others go on. The correct
responses are on every player's page, so this is a game of trust among friends, with ratings and
a record to protect: statistical checks and reports are the plan for the ranked ladder.

**Votes.** Nobody is the referee online, so the y/n overrule becomes a vote, and a vote
interrupts the game for everyone. Between clues — after the rebounds, before the next pick — the
line at the foot of the screen offers **I was right on the last clue** (`y`) if you were ruled
wrong, and **Challenge** (`n`) if someone else was ruled right. A call brings up the vote on every
screen: what was said, the correct response, Yes / No (`y` / `n`). A reversal passes with a majority
of the players, the caller's own vote included — one of the other two in a three-player game; a
challenge needs every other player (never in a two-player lobby). One vote per response, on the
clue just played only: once the next clue starts, that's that. A reversal takes back what anyone —
the archive's contestants and the other players alike — made on that clue after the reinstated
response, and gives the reinstated player the board. The host tallies and announces; a vote
nobody settles in 45 seconds stands. Final Jeopardy! rulings get a last call before the game is
reported.

**Pauses.** An online game can't be paused by one person, but anyone can ask for one (`p`, or the
button at the foot of the screen, any time): a majority grants it, it takes effect between clues
(right away if the game is between clues, otherwise after the current clue), and anyone resumes.

**The lobby.** The host's settings (contestants, speed, timing) apply to everyone; the others see
them and can't change them (their own settings are for their own games). Each player has a
**Test my mic** button whose result shows beside their name for all to see, and a **Ready** button;
the host's Start lights up when everyone else is ready. The code and the invite link copy with one
click.

**Ring-ins.** The lights open at one host-named instant on every screen (clocks are synced to the
host's at the start and again now and then). When you press, your podium lights and the buzzer
sounds at once; the host's word on who was first follows in a moment, and if it wasn't you the
light moves and the line says who beat you. While the slowest voice is still reading, the line says
whose it's waiting for.

The service is a Supabase project (Postgres, Auth, Realtime, two edge functions); the client is
the vendored `supabase-js`. Details in `PUBLISHING.md`.

## Picking up where you left off

Once you've finished a game, every J! Archive page marks it: a gold `✓` after its link in the
season lists (hover for the date and your score), and a note next to **Play Live** on the game's own
page. A small **J-Play Live** panel in the corner of every archive page has one big button and a
few links: the next game after the last one you played, the previous one, the most recent complete
game in the archive (yesterday's, since today's may still be half-entered), and online play. Which
is the big button depends on how you play: a newcomer gets the game on the page, or the most recent complete one; someone climbing
through the games gets the next one; someone working back in time gets the previous one; someone
who last played the newest game gets the newest; someone who last played online gets online. One
click opens the game ready to start, with your settings. The list lives in the extension's own
storage on this computer and is rebuilt from the saved games on the site if the extension is ever
reinstalled; with an account it is kept online too. The `×` hides the panel for the rest of the
browser session.

## High scores and statistics

Every finished game is recorded in this browser (your score, place, accuracy, Coryat score, Daily
Double and Final Jeopardy! results and wagers, the game) and listed under **High scores** on the
setup screen and the final screen, with your win rate, average score, average and best Coryat,
Daily Double and Final Jeopardy! success rates and average wagers, and your **streaks**: games won
in a row and days played in a row (both current and best). In a multiplayer game each player has
their own entries, chosen by name at the top of the list. The final screen also has
**Game dynamics**: everyone's final and Coryat scores with their right/wrong counts, and a chart
of every player's money after each clue (hover for the numbers), like the archive's own. The **Coryat score** is your money from the regular
clues alone: wrong responses count against you, a Daily Double counts at its face value when right
and costs nothing when wrong, and Final Jeopardy! is left out — the usual measure for playing along
at home. A result edited after the game ends (a Final Jeopardy! call overruled with `y`, or **Edit
results** on the final screen) changes the saved game too. It is all local to this computer for
now; sign-in and online play are on the list.

## The look

J-Play Live has a look of its own, built from its icon: the ring-in button (yellow, white, red) is the mark beside
the name, and a row of small lights runs round every clue, dim until you may ring in, yellow when you may, red for
a moment when you were early. Categories are pale labels, clues are blue tiles, played ones sink into the page.
There is one yellow button on a screen; everything else is quiet. The colors and type are variables at the top of
`live.css`; the clue is set in Averia Serif Libre and the board in Anton, both in `fonts/` (SIL Open Font License)
and declared at runtime from the extension's own URLs. It uses none of the show's logo, artwork or lettering; keep
it that way.

## Screens before a game

- `welcome.html` (`welcome.js`, `tryit.js`, `site.css`) opens once after installing and from the toolbar button:
  one button to a first game, or to the next one for someone who has played, and one made-up clue to try.
  `index.html`, the install page, uses the same `site.css` and `tryit.js`.
- The first screen (`showSetup` in `live.js`) has who you're playing, three pictures of how it goes (folded away
  after a first finished game), two choices and Start. Playing with people and the better voice are a button each
  below it (`refreshDoors`): someone playing alone never has to look at them. `#jp_live` has the class `jp-home` until a game starts,
  which hides the scores, the clock and Pause.
- Settings (`settingsForm`) is one window with four tabs, the same before a game, during one and in a lobby.
- An unfinished game is kept after every clue (`keepUnfinished`, `jpLiveUnfinished` in the page's storage, the five
  most recent), and the first screen offers to go on with it when the same people are playing.
- `micReady` settles the microphone before a game's first clue: Chrome's question, or a way on by typing.
- What someone new runs into is checked in `test/newcomer_test.js`, with the contrast and size of the words.
  A row is a name, at most one line about it, and a control with `data-s="<setting>"`; every change goes through
  `changeSetting`. Put anything technical under Advanced.
- Never add a permission for any of this: Chrome switches an extension off for everyone who has it until they
  accept a new one. `test/welcome_test.js` checks.

## Sounds

The game ships with small synthesized tones so it works out of the box. Drop files into
`sounds/` to replace them (mp3, wav, ogg or m4a), named:

`boardfill`, `select`, `lights`, `buzz`, `lockout`, `timeout`, `right`, `wrong`, `dd`, `fj`,
`think` (the Final Jeopardy! track; without a file, an original calm built-in tune plays, timed to the
Final Jeopardy! clock; set **Final Jeopardy! music** to Off in Settings for silent thinking time), `roundend`,
and the success cues: `sweep` (you ran the category — all five clues right), `ddright` (your Daily
Double was right), `fjright` (your Final Jeopardy! response was right), `win` (you won the game: a
short original fanfare). Nothing plays for a loss.

For example `sounds/timeout.mp3` or `sounds/think.wav`. Use royalty-free sounds; the show's
own cues are Sony's.

## Changing the voice later

`live.js` only ever calls `hostSay(text)` and `contestantSay(who, text)`, which sit on top of
`JPAudio.speak`. A cloud voice (OpenAI, ElevenLabs, Google) would replace `speak` with a
fetch to that API plus playback of the returned audio; nothing else needs to change.

## License and trademarks

MIT (see `LICENSE`), building on Wayne Davison's MIT-licensed j-play. Not affiliated with Jeopardy
Productions, Sony Pictures Television, or the J! Archive; *Jeopardy!* is a trademark of Jeopardy
Productions, Inc. The extension ships none of the show's music, artwork, or logos. Privacy policy:
`store/privacy-policy.md` (published at https://jmckee1727.github.io/j-play-live/store/privacy-policy.html).
Source and issues: https://github.com/jmckee1727/j-play-live.
