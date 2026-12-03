# Spotify Lyrics Overlay

A see-through window that floats on top of everything and shows synced lyrics for whatever the **Spotify desktop app** is playing. Windows only.

## Run it

You need [Node.js](https://nodejs.org) (the LTS version is fine).

```
cd spotify-lyrics
npm install
npm start
```

Then play something in Spotify.

## How to use

- **Cat button:** a round cat floats on your screen. **Click** it to show/hide the lyrics, **drag** it to move it (it remembers where), **right-click** for a menu (settings, click-through, Quit). It spins while music plays and gets a green ring while the lyrics are showing. The **✕** on the lyrics window only hides them; quit from the cat's menu.
- **Move:** drag the window anywhere. **Resize:** drag its edges.
- **Hover** over it to show the top bar: song name, sync buttons, lock and close.
- **Lyrics too early/late?** Use **−** / **+**, or press `[` / `]` (0.25 s steps). Press `0` to reset. The setting is saved.
- **Settings:** click **⚙** (or press `S`) to change the font, sizes, colors, karaoke fill, number of lines shown (1/3/5), alignment, outline and background. Settings open in their own window; the lyrics, bars and cat show a live preview (Demo, or the real song). Click **Done**, press `Esc` or close the window when you're finished. Everything is saved.
- **Visualizer:** spikes around the cat and bouncing bars in their own little window (drag it to move, drag its edges to resize; turn it on/off from the cat's menu → Bars) move with whatever your PC is playing. In settings you can turn each one on or off, pick the color (same as highlight, custom, or rainbow) and set the strength.
- **Translation:** turn on "Show translation" in settings and pick a language. The current line then shows the original on top and the translation under it. It uses Google Translate's free web service, which is unofficial and might stop working one day; songs already in the chosen language show no translation.
- **Ctrl+Shift+L:** click-through mode, so clicks pass through to whatever is behind the window. Press again to unlock.
- **Ctrl+Shift+H:** hide or show the window.

## How it works

- `media.ps1` asks Windows what Spotify is playing (title, artist, position). It's the same info as the volume-key pop-up, so you don't need a Spotify login or API key.
- `lyrics.js` looks the song up on [LRCLIB](https://lrclib.net), a free lyrics database with timestamps for each line.
- `main.js` creates the window and keeps track of the song position.
- `index.html` draws the lines and fills in the current one like karaoke.

## If something's off

- **Stuck on "Waiting for Spotify":** it has to be the Spotify *desktop app*, not the web player. Windows' media controls need to be on (they are by default).
- **"No lyrics found":** LRCLIB doesn't have every song, especially smaller Thai songs.
- **Lyrics slowly drift after seeking:** pause and play again, or adjust with `[` `]`.
