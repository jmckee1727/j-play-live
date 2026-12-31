# Chrome Web Store listing (draft)

**Name:** J-Play Live: play along on J! Archive
**Category:** Fun
**Language:** English
**Homepage / support URL:** https://github.com/jmckee1727/j-play-live (issues: https://github.com/jmckee1727/j-play-live/issues)
**Privacy policy URL:** https://jmckee1727.github.io/j-play-live/store/privacy-policy.html

## Summary (132 characters max)

Play archived Jeopardy! games live on J! Archive: clues read aloud, ring in, answer by voice, race the original contestants.

## Description

Turn any game on the J! Archive fan site into a live game you can play.

The host reads each clue aloud. When the lights come on around it, press Space or click to ring in, then say your answer or type it. You're up against the three contestants who played that day: they answer what they answered on the show, as fast as you choose, from Easy to Champion.

GETTING STARTED
Add the extension and your first game opens by itself, ready to start. After that, open any game on j-archive.com and press Play Live above the board. No account needed.

PLAY WITH PEOPLE
• Invite a friend: send a link and you're on the same board from your own computers.
• Challenge a friend: after a game, copy a link with your whole game in it. They play the same board whenever they like, with you ringing in when you did. No account needed.
• Two or three of you at one keyboard, each with a name, a key and a score.
• Find a match, ranked or not, on a game none of you has played. Come at match hour, Sundays at 8 PM Eastern, when players look for each other.
Playing online needs a free account.

SHORT ON TIME?
• Choose Short on the first screen: one round and the final, about 10 minutes.
• Today's game: a new short one every day, the same for everyone who plays, with a result to share that gives no answers away.
• Save and quit whenever you like, and pick the game up where you left it.

THE WHOLE GAME
• Daily Doubles and Final Jeopardy! with wagers, including the contestants' own.
• Pick clues by voice ("Science for 600") or by clicking.
• Answers judged the way the show does: "what is" is optional, last names are enough, typos and mishearings are forgiven. Disagree? One key overrules it.
• Pause at any time, go back to an earlier clue, or fix a result.
• High scores, streaks and statistics, and a check mark beside every game you've finished.

A BETTER VOICE, IF YOU WANT IT
One free download gives the host a natural voice and hears your answers better. Both run on your own computer. Until then the game uses your computer's built-in voice and Chrome's speech recognition.

Built on the open-source j-play extension by Wayne Davison, whose "review" mode is still included.

This extension only runs on j-archive.com pages (the game on game pages; on the rest of the site it only marks the games you have played) and modifies them locally in your browser. It collects no data unless you create an account for online play, in which case your display name, email (for sign-in only), results and ratings are kept with the account, where other players can see your name, results and ratings; see the privacy policy. Speech recognition, if you answer by voice, runs on your computer once the studio ear is downloaded; until then Chrome's built-in service is used, which processes audio through Google. The studio voice downloads the open-source Kokoro speech model from Hugging Face once and caches it locally.

Not affiliated with Jeopardy Productions, Sony Pictures Television, or the J! Archive. Jeopardy! is a trademark of Jeopardy Productions, Inc.

## Screenshots (1280×800) — in store/screenshots/

For the next release, in `store/screenshots/next/`, all on the made-up game (no real clues), in this order:
`1-clue.png` a clue with the lights on, `2-board.png` the board partway through a round, `3-response.png` an
answer judged, `4-setup.png` the first screen (`4-setup.png` retaken for 0.24.0, the rest for 0.23.0), `5-lobby.png` a lobby with friends (invented names). Made with
`node test/looks.js out store-1-clue store-2-board store-3-response setup lobby`. The promo tiles
(`promo-small.png`, `promo-marquee.png`) are drawn by `node test/promo.js`.

The set in the store now is `1-clue.png` to `7-vote.png` in `store/screenshots/`. Those show real clue text and the
old look: replace all of them.

## Privacy practices form (Developer Dashboard)

- Single purpose: lets the user play along with archived game shows on j-archive.com.
- Permission justifications:
  - `offscreen`: runs the on-device speech model in a hidden extension page.
  - Host permission `j-archive.com/showgame*`: the pages the game runs on.
  - Host permissions `huggingface.co`, `*.hf.co`: downloading the open-source speech model files, once, at the user's request.
- Remote code: none. All code ships in the package; the model download is data (weights), not code.
- Data usage. Nothing is collected unless someone makes an account for online play. With an account the form should say so, to match the privacy policy:
  - Personally identifiable information: yes (email address, used only to sign in; display name).
  - Authentication information: yes (password, kept only as a hash by the sign-in service).
  - Personal communications, location, health, financial information, web history: no.
  - User activity / website content: game results, and in an online game what a player rang in, said or typed as an answer.
  - Not sold, not used for anything but the game, not used for credit: all three boxes hold.
  - Earlier notes here said that no user data is collected or transmitted. Check what the dashboard says now, and correct it if it still says that.
