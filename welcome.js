// welcome.js -- fits welcome.html to someone who has played before: the next game after their last.
// Reads only the list of finished games that played.js keeps on this computer.
(function() {
    const $ = function(id) { return document.getElementById(id); }, GAME = 'https://j-archive.com/showgame.php?game_id=';
    let store = null; try { store = chrome.storage.local; } catch (e) { }
    if (!store) return;
    store.get([ 'jpLivePlayed', 'jpLiveLast' ], function(r) {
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
    });
})();
