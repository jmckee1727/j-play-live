// welcome.js -- fits welcome.html to someone who has played before: the next game after their last.
// Reads only the list of finished games that played.js keeps on this computer.
(function() {
    const $ = function(id) { return document.getElementById(id); }, GAME = 'https://j-archive.com/showgame.php?game_id=';
    let store = null; try { store = chrome.storage.local; } catch (e) { }
    if (!store) return;
    store.get([ 'jpLivePlayed', 'jpLiveLast', 'jpLiveDaily' ], function(r) {
        const games = (r && r.jpLivePlayed) || { }, last = r && r.jpLiveLast; if (!last || !last.id) return;
        // follow the chain of "next game" links over games already played
        let cur = last.id, next = '', seen = 0;
        while (seen++ < 500) { next = games[cur] ? games[cur].next : last.next; if (!next || !games[next]) break; cur = next; }
        const n = Object.keys(games).length;
        $('title').textContent = 'Welcome back';
        $('text').textContent = (n == 1 ? 'You’ve finished a game' : 'You’ve finished ' + n + ' games') + ', most recently ' + ((games[last.id] || last).t || 'one from the archive') + '.';
        $('play').textContent = 'Play the next game';
        $('play').href = next ? GAME + encodeURIComponent(next) + '#jplive-next' : GAME + encodeURIComponent(cur) + '#jplive-continue';
        $('friend').hidden = true;
        // Today's game first, until it's played; the next one stays a link below it.
        const today = JPDaily.dayKey(), day = (r && r.jpLiveDaily) || { }, did = day.done && day.done[today];
        if (did) { $('text').textContent += ' Today’s game: ' + JPDaily.money(did.score) + '. There’s a new one tomorrow.'; return; }
        const go = $('play').href;
        $('play').textContent = 'Play today’s game';
        $('play').href = GAME + ((day.game && day.game[today]) || JPDaily.gameFor(today, 0)) + '#jplive-daily';
        $('text').textContent += ' Today’s game takes about 10 minutes and is the same one for everyone.';
        const a = document.createElement('a'); a.id = 'next'; a.href = go; a.textContent = 'play the next game';
        $('other').prepend('Or ', a, '. ');
    });
})();
