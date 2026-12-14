# wish-tunes 🎶

Song wishes by QR code. Guests scan a code, find songs and vote. The app sorts the wishes by
votes and writes them into a real Spotify playlist. Playback runs in djay or Spotify. New wishes
arrive as a Windows notification and as a push on your phone.

The pages and the flyer come in English and German. English is the default; the **DE** button at
the top right switches to German.

![Guest page](docs/guest.png)

## How it works

- **Guests** open the page by QR code. No login, no account. They search songs, wish them and vote with ▲/▼.
  Each device has one vote per song. Your own wish counts as the first vote.
- **Order**: the playlist is sorted by votes. On a tie, the older wish comes first.
- **Playlist**: the app creates a private playlist in the host's Spotify account and updates the
  order automatically (about 8 seconds after the last change, can be switched off).
- **Playback**: the app controls nothing. You play the playlist in djay or Spotify. The guest page
  shows "Now playing" when djay reports it over OSC. Guests cannot change the playlist.
- **Windows**: a small PowerShell script asks the app every 8 seconds and shows Windows toasts for
  new wishes and a new number one. Android phones get a push through ntfy.

## Requirements

- Node.js 20 or newer. A Raspberry Pi, a Windows PC or any Linux machine will do. Guests in the
  same WLAN, or the machine reachable through Tailscale Funnel
- A Spotify account with **Premium** (Spotify requires it for apps in development mode and for
  remote control)
- Optional: a Windows PC for the notifications, djay Pro for automatic "played" detection

> Spotify apps in development mode are limited to 5 logged-in Spotify accounts. Only your account
> logs in here, so that is fine. Search returns at most 10 tracks per request. The API has a rate
> limit; the app asks sparingly (cache, sync only on changes).

## 1. Create a Spotify app

The app needs its own Spotify app in the developer dashboard. This is the "service" that holds the
client ID, the secret and the allowed redirect address. It is free and takes about five minutes.

1. Open <https://developer.spotify.com/dashboard> and log in with your Spotify account.
2. Click **Create app**.
3. Fill in the form:
   - **App name**: `wish-tunes` (any name works)
   - **App description**: `Song wishes for my party`
   - **Website**: leave empty or enter your Funnel address
   - **Redirect URIs**: `http://127.0.0.1:3000/auth/callback`
     Click **Add** after typing. If you also use Tailscale Funnel, add
     `https://<pi>.<tailnet>.ts.net/auth/callback` too. Both may be in the list at the same time.
   - **Which API/SDKs are you planning to use?**: tick **Web API**
4. Accept the terms and click **Save**.
5. Open the new app and click **Settings**:
   - Copy the **Client ID**.
   - Click **View client secret** and copy the **Client secret**.
6. Open **User Management** in the same app and add the e-mail address of your own Spotify account
   as a user. A new app is in **Development mode**, and only listed accounts may log in. Without
   this step the login fails with `403`.
7. Put both values into the `.env`:

   ```
   SPOTIFY_CLIENT_ID=your-client-id
   SPOTIFY_CLIENT_SECRET=your-client-secret
   ```

The redirect URI must match exactly: same spelling, same port, no trailing slash. The address has to
be in the list before you click **Log in** in the app. With Tailscale Funnel the login works from any
device. Without Funnel, open the host page on the machine that runs the app, or use the paste helper
in section 3.

Your account needs **Spotify Premium**. Spotify refuses playlist changes for free accounts.

Spotify docs: <https://developer.spotify.com/documentation/web-api>

## 2. Install on a Raspberry Pi

```bash
# Install Node.js 20+ (if it is not there yet)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

# Go to the project folder, for example
cd ~/wish-tunes

npm install --omit=dev
cp .env.example .env
nano .env
```

Fill in the `.env`:

```
SPOTIFY_CLIENT_ID=...
SPOTIFY_CLIENT_SECRET=...
ADMIN_PIN=12345678        # your own long PIN for the host page
PUBLIC_URL=http://192.168.1.50:3000   # address in the WLAN,
                                      # with Funnel: https://pi.tailnet-abc.ts.net
```

Spotify accepts HTTP only for `127.0.0.1`. If `PUBLIC_URL` is a LAN address with `http://`, also set
`SPOTIFY_REDIRECT_URI=http://127.0.0.1:3000/auth/callback` and add exactly that address in the
dashboard. Otherwise Spotify refuses the login.

Start:

```bash
npm start
```

Then:

- Guests: `http://<pi-address>:3000/`
- Host: `http://<pi-address>:3000/admin`

Without `ADMIN_PIN` the app creates a random PIN and writes it to `data/admin-pin.txt`. The PIN is
also printed at startup.

## 3. Connect Spotify

1. Open the host page.
2. Log in with the PIN.
3. Click **Connect Spotify** and allow access.

With Tailscale Funnel and a matching `SPOTIFY_REDIRECT_URI`, the login works from any device.

Without Funnel: open `http://127.0.0.1:3000/admin` in the browser on the machine that runs the app
and connect there. If you start from another PC, the redirect goes to that PC's `127.0.0.1` and does
not load. Then copy the complete address from the address bar (it contains `?code=...`) and paste it
under **Log in on another device?**.

## 4. QR code

The host page shows the QR code for the guests. Print it or show it on a screen. Check the address
below it: a phone must be able to reach it (same WLAN or Funnel). If the machine has more than one
network address, set `PUBLIC_URL` in the `.env`.

## 5. Tailscale Funnel (public access)

Funnel gives the app a public HTTPS address like `https://pi.tailnet-abc.ts.net`, even behind a home
router. Guests then need no WLAN. The app itself stays on your machine; Tailscale only forwards the
web traffic.

### What has to be on first

Funnel needs four things. Check them in the admin console before you start:

1. **Tailscale 1.38.3 or newer** on the machine: `tailscale version`.
2. **MagicDNS and HTTPS certificates**: open <https://login.tailscale.com/admin/dns>, turn on
   **MagicDNS**, then under **HTTPS Certificates** click **Enable HTTPS** and confirm the notice.
3. **Funnel attribute**: the first `tailscale funnel` command asks for approval in the browser and
   adds the attribute to your policy file. Accept it once.
4. **The app must run** and listen locally. Start it with `npm start`.

Docs: <https://tailscale.com/docs/features/tailscale-funnel>

### Turn it on

Look at the current state:

```bash
sudo tailscale funnel status
```

Start Funnel for this app and keep it running after a reboot:

```bash
sudo tailscale funnel --bg 3000
```

The output shows the public address:

```
https://pi.tailnet-abc.ts.net
|-- / proxy http://127.0.0.1:3000
```

If another service already uses port 443, use 8443 instead:

```bash
sudo tailscale funnel --bg --https=8443 3000
```

The address is then `https://pi.tailnet-abc.ts.net:8443`. Funnel allows only the ports 443, 8443
and 10000.

Then in the `.env`:

```
PUBLIC_URL=https://pi.tailnet-abc.ts.net
SPOTIFY_REDIRECT_URI=https://pi.tailnet-abc.ts.net/auth/callback
```

With port 8443, write the port into both addresses.

Add this redirect URI in the Spotify dashboard too (section 1). Restart the app. Open `/admin`
through the Funnel address. QR code and notification address then use this public address, and the
Spotify login runs directly through the Funnel.

### Turn it off

```bash
sudo tailscale funnel --bg --https=443 3000 off   # remove this one route
sudo tailscale funnel reset                       # remove all Funnel and Serve routes
```

`reset` also removes Serve routes that point to other services on the same machine.

### Notes

- Funnel is **public**. Use a long admin PIN and close the wish list after the party.
- Audio does not run through the machine. Spotify streams directly to djay. Only pages and API go
  through the Funnel.
- No path prefix (`--set-path`), or the app paths break.
- The Funnel address must belong to your tailnet domain (`*.ts.net`).
- Windows: install Tailscale for Windows, log in, open a terminal and run the same
  `tailscale funnel --bg 3000` there.

## 6. Play the music (djay or Spotify)

The app has no playback control on purpose. You start the music in djay or in the Spotify app. The
app only collects and sorts the wishes.

1. Open the playlist in djay or in Spotify.
2. Start playback there.
3. When new wishes arrive, refresh djay: **Refresh** in the library menu (`Ctrl+R` on Windows,
   `Cmd+R` on macOS). New songs and the new order then show up in the playlist. djay does not
   reload by itself.

The guest page shows "Now playing" as soon as djay sends over OSC (section 7). Without OSC, the guest
page only shows what Spotify reports — with djay that is usually nothing.

### Played songs

A song that has played stays in the list as an entry, but sits at the bottom and is marked "played".
It leaves the Spotify playlist, because the sync only takes unplayed songs. Votes for it are closed.

There are two ways to mark a song as played:

- **Automatically through djay** (section 7).
- **By hand**: on the host page, tap **Played** in the wish row. **Put back** removes the mark.

## 7. Detect played songs automatically (djay OSC)

djay Pro can send its state over OSC (UDP): title, artist, length, whether the deck is running, the
position of the line faders and the position of the crossfader. The app listens.

A song counts as played when the room hears it for 20 seconds. The app counts only the deck whose
line fader is open and whose crossfader side is open, and only the time in which that deck is
audible. A song you pre-listen through the headphones (fader closed) does not count and does not drop
out of the playlist. If you open the fader after 20 seconds, counting starts then. The same rule
applies to "Now playing" on the guest page.

With four decks, djay does not report how the decks hang on the crossfader. The app assumes decks 1
and 3 on the left, decks 2 and 4 on the right. If your setup is different, the crossfader counts
wrong; line fader and playback state are still correct.

OSC needs **djay Pro 6** with the pro features unlocked. Older versions do not send OSC.

1. Open the Advanced settings in djay Pro:
   - **Windows**: click the menu button (≡) at the top left of the main toolbar, then **Advanced**
     under **Settings**. Scroll all the way down to **OSC**.
   - **macOS**: **djay Pro → Settings** (⌘,) and click **Advanced**.
2. Turn on **Enable OSC**.
3. Enter the **IP address** and the **Port** of this app:
   - djay and the app on the same machine: `127.0.0.1` and `9000`
   - djay on another machine in the same WLAN: the LAN address of the app machine, port `9000`
   - djay on another network: the Tailscale IP of the app machine (`tailscale ip -4` shows it, form
     `100.x.y.z`), port `9000`. The machine with djay must run Tailscale and be logged in to the same
     account.

   The Funnel address does not work here: it only carries HTTPS, and OSC runs over UDP.
4. **Status** in djay Pro shows whether it sends and how many messages per second it sends. Click
   **Stop** there to stop sending. djay remembers the setting and starts sending again on the next
   launch.
5. The **djay Pro** card on the host page shows "connected" as soon as messages arrive. There you
   also see which song djay plays right now and whether the deck is audible.
6. To switch detection off: the **Detect played songs automatically** switch in that card.

If the card stays on "waiting": check the IP and the port, check that both machines see each other
(`ping <ip>` or `tailscale ping <machine>`), and check the firewall on the app machine (UDP `9000`).

djay manual: <https://help.algoriddim.com/user-manual/djay-pro-windows/settings/osc>

### The playlist does not refresh by itself

djay reads the Spotify playlist once and then keeps its own copy. The app cannot push changes into
djay. Reload by hand after a sync:

Press **Refresh** in the djay library menu (`Ctrl+R` on Windows, `Cmd+R` on macOS).

That is all. New songs and the new order then show up in the playlist. You can do it between two
tracks; a running track keeps playing.

Change or disable the port with `DJAY_OSC_PORT` in the `.env` (default `9000`, `0` = off). The port
must be open in the firewall of the machine (it is on a standard installation).

The match uses title and artist. Small spelling differences are fine. If djay plays a song that is
not on the wish list, nothing happens — it only shows in the log (`journalctl -u wish-tunes`).

## 8. Windows notifications

1. Copy the **token** from the host page.
2. Open `windows/start-notifications.cmd` in a text editor.
3. Set `SERVER` to the address of your machine, for example `http://192.168.1.50:3000` or your
   Funnel address.
4. Set `TOKEN` to the copied token.
5. Double-click the file. A minimised PowerShell window stays open; close it to stop.

You get toasts for:

- a new song wish
- a new number one
- a failed playlist sync

The script asks the app every 8 seconds (no cloud service, only your machine). The log is at
`%TEMP%\wish-tunes-notifications.log`.

Windows hides messages when djay runs full screen ("Do not disturb" for full-screen apps). Then turn
off the automatic full-screen and game rules in Windows settings under **System → Notifications →
Do not disturb**, or run djay in a window.

### Push to an Android phone (ntfy)

All messages also go to a phone as a push. No account needed. The messages travel through the ntfy
service (default: `ntfy.sh`).

1. Install the **ntfy** app on the phone (Play Store, F-Droid or App Store).
2. On the host page open **Settings → Push to your phone (ntfy)** and copy the topic.
3. In the ntfy app: tap **+**, paste the topic, **Subscribe**.

The topic works like a password: anyone who knows it can read along. Only the host page shows it;
the guest page and `/api/state` do not contain it. It is created at the first start as a long random
value (`wish-tunes-` plus 32 characters) and lives in `data/state.json`. Own topic: `NTFY_TOPIC` in
the `.env`. Own server: `NTFY_SERVER`.

## 9. Autostart on the Pi (systemd)

```bash
sudo cp deploy/wish-tunes.service /etc/systemd/system/
sudo nano /etc/systemd/system/wish-tunes.service   # check user and path
sudo systemctl daemon-reload
sudo systemctl enable --now wish-tunes
sudo systemctl status wish-tunes
```

## 10. Windows instead of a Raspberry Pi

The project also runs on Windows. You only need Node.js 20 or newer; there are no native packages.

1. Install the packages once: `npm install --omit=dev` in the project folder.
2. Start the server with a double-click on `windows/start-server.cmd`. The file switches to the
   project folder on its own, checks that Node.js is there and runs `node server.js`. The window
   shows the log; close it to stop the server. `npm start` in a terminal does the same.
3. Autostart: a task in Windows Task Scheduler, trigger "At log on", action
   `cmd /c "<project folder>\windows\start-server.cmd"`. Turn off sleep mode.
4. On the first start the Windows firewall asks. Allow `node.exe` for private networks, otherwise
   guests in the WLAN cannot reach the page.
5. Address in the WLAN: `PUBLIC_URL=http://<lan-ip>:3000`. The Spotify redirect stays
   `http://127.0.0.1:3000/auth/callback`.
6. djay on the same PC: OSC target `127.0.0.1`, port `9000`.
7. Notifications: `windows/start-notifications.cmd` with `SERVER=http://127.0.0.1:3000`.
8. From outside: Tailscale Funnel is available for Windows too.

## Running the host page

- **Accept wishes and votes**: switch off when the list is full. Guests then see a note.
- **Sync the playlist automatically**: on/off. The sync replaces the order in the Spotify playlist.
- **Sync now**: sync by hand.
- **New playlist**: creates a new Spotify playlist. The old one stays.
- **Remove**: takes a wish out of the list and the playlist.
- **Log out**: ends the host session (valid for 12 hours).

## Data and security

- `data/state.json`: wishes, votes, settings, events.
- `data/tokens.json`: Spotify token (refresh token). Do not share this file.
- `data/admin-pin.txt` and `data/session-secret.txt`: access to the host page.
- The app has no guest account. Anyone with the address can wish and vote. That is intended.
- Through Tailscale Funnel the page is public. Use a long admin PIN and close the wish list after the
  party.
- Guests can only wish and vote. Spotify access and playlist changes are bound to the PIN session.

## Demo mode (test without Spotify)

In the `.env`:

```
SPOTIFY_MOCK=1
```

Then `npm start` and open the page. Search, wishes, votes and the playlist are simulated. Remove
`SPOTIFY_MOCK` again before the party.

## Status

Tested with demo mode, on a Raspberry Pi and on Windows. The Spotify login, the playlist rename,
djay OSC, the Windows toast and the print result need a real run with your own hardware. Check them
before the party.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Spotify is not connected" | Connect Spotify on the host page. |
| Login ends on an error page | Check the redirect URI in the dashboard. Log in on the machine that runs the app, or paste the callback address. |
| `403` during sync | Premium active? Right Spotify account? App in development mode unlocked for your account? |
| Guests cannot reach the page | Same WLAN, check address and port, open the firewall. From outside: set up Tailscale Funnel. |
| QR code shows the LAN address | Set `PUBLIC_URL` in the `.env` to the Funnel address and restart the app. |
| Spotify says "Redirect URI mismatch" | The redirect URI must match the Funnel address exactly, including the port. Add it in the dashboard and restart the app. |
| `429` from Spotify | Rate limit reached. Wait a moment; the app tries again. |
| No Windows toasts | Check server and token in the `.cmd`, read the log in `%TEMP%`. Are notifications allowed in Windows? |

## Project structure

```
server.js                 Express server, guest and host API
lib/spotify.js            Spotify login, search, playlist
lib/store.js              JSON store for wishes and events
lib/ntfy.js               Push messages through ntfy
lib/djay.js               OSC listener for djay Pro
public/index.html         Guest page (DE/EN)
public/admin.html         Host page (DE/EN)
public/i18n.js            Language switch DE/EN
public/flyer.html         Printable flyer (DE/EN)
public/flyer.pdf          A4 flyer, one page
public/app.js             Guest logic
public/admin.js           Host logic
public/style.css          Styling
windows/start-server.cmd  Starts the server on Windows
windows/notify.ps1        Windows toasts
windows/start-notifications.cmd
deploy/wish-tunes.service systemd unit for the Pi
docs/guest.png            Picture of the guest page
```

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 EggiBord.
