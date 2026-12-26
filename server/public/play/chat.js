// Text chat and voice chat for a room with any number of players. Voice is a
// mesh: every player holds one WebRTC connection to every other player who
// turned voice on. Signalling goes through the game's realtime connection, so a
// match still holds one socket per player.

// Voice is a mesh: each voice player holds one connection to every other voice
// player. Ten players would need 45 connections on every phone, so voice stops
// at a few players. Text chat has no limit.
const MAX_VOICE = 5;

const esc = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function mountChat({ room, name, playerId }) {
  const code = (room || '').toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) return null;

  // The chat button lives in the three-dot menu, next to Back and Full screen.
  const chatBtn = document.createElement('button');
  chatBtn.type = 'button';
  chatBtn.id = 'chatBtn';
  chatBtn.textContent = 'Chat';
  if (window.gcMenu) window.gcMenu.add(chatBtn);
  else (document.querySelector('.topbar .tb-right') || document.querySelector('.topbar')).appendChild(chatBtn);

  const dock = document.createElement('section');
  dock.className = 'dock';
  dock.innerHTML = `
    <div class="row" style="justify-content:space-between">
      <strong>Chat</strong>
      <div class="row">
        <button id="voiceBtn" class="ghost mic" type="button">Voice: off</button>
        <button id="micBtn" class="ghost mic" type="button" hidden>Mic: on</button>
        <button id="closeChat" class="ghost" type="button">Close</button>
      </div>
    </div>
    <div class="people" id="people"></div>
    <div class="msgs" id="msgs"></div>
    <p class="hint" id="hint">Text is always on. Voice works for up to ${MAX_VOICE} players in a room. A relay carries voice when phones cannot reach each other.</p>
    <div class="row">
      <input id="chatText" maxlength="120" placeholder="Say something" />
      <button id="chatSend" type="button">Send</button>
    </div>`;
  document.body.appendChild(dock);

  const msgs = dock.querySelector('#msgs');
  const hint = dock.querySelector('#hint');
  const input = dock.querySelector('#chatText');
  const voiceBtn = dock.querySelector('#voiceBtn');
  const micBtn = dock.querySelector('#micBtn');
  const people = dock.querySelector('#people');

  let sendRaw = () => false;
  let online = false;
  let micStream = null;
  let micOn = false;
  let micMuted = false;
  /** One entry for each player who has voice on: their connection, mute state and audio. */
  const peers = new Map();
  const names = new Map();
  let iceServers = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  let relayKind = '';

  // The Worker hands out STUN plus a TURN relay. Direct phone to phone comes
  // first; a new connection over the relay takes over when that path is blocked.
  const iceReady = fetch('/api/ice')
    .then((response) => response.json())
    .then((body) => {
      if (Array.isArray(body?.result?.iceServers) && body.result.iceServers.length) iceServers = body.result.iceServers;
      relayKind = String(body?.result?.relay || '');
    })
    .catch(() => {});

  // A relay-only connection must not offer the local addresses. Keep the TURN
  // servers and drop the STUN ones.
  const isTurn = (server) => {
    const urls = Array.isArray(server?.urls) ? server.urls : [server?.urls];
    return urls.some((url) => /^turns?:/i.test(String(url)));
  };
  const turnOnly = () => iceServers.filter(isTurn);

  function peerConfig(relay) {
    if (!relay) return { iceServers, iceTransportPolicy: 'all' };
    return { iceServers: turnOnly(), iceTransportPolicy: 'relay' };
  }

  const send = (event, data) => (online ? sendRaw(event, data) : false);
  const say = (text) => {
    hint.textContent = text;
  };

  function addLine(who, text) {
    const line = document.createElement('div');
    line.className = 'line';
    line.innerHTML = `<span class="who">${esc(who)}</span> ${esc(text)}`;
    msgs.appendChild(line);
    msgs.scrollTop = msgs.scrollHeight;
  }

  // A note from the app itself. It lands in the chat panel, so a player can
  // read it later, and in the hint line.
  function system(text) {
    const line = document.createElement('div');
    line.className = 'line sys';
    line.textContent = text;
    msgs.appendChild(line);
    msgs.scrollTop = msgs.scrollHeight;
    say(text);
  }

  const fullText = () => `Voice is full. Voice stops at ${MAX_VOICE} players in a room. Text chat still works.`;
  const refusedText = (who) => `Voice is full. ${who} cannot join voice. Voice stops at ${MAX_VOICE} players. Text chat still works.`;
  // One note for each player who was told no, so the panel stays readable.
  const fullNoted = new Set();
  function noteFull(who, key) {
    if (fullNoted.has(key)) return;
    fullNoted.add(key);
    system(refusedText(who));
  }

  // ------------------------------------------------------------ names

  function rememberName(id, value) {
    if (!id || !value) return;
    names.set(id, String(value).slice(0, 20));
  }

  function nameOf(id) {
    return names.get(id) || `Player ${String(id).slice(0, 4)}`;
  }

  // ------------------------------------------------------------ voice list

  // The number of other voice players this phone can hold. This player counts
  // as one of the group.
  const voiceRoomLeft = () => peers.size < MAX_VOICE - 1;

  function peerRow(id) {
    if (!id || id === playerId) return null;
    let peer = peers.get(id);
    if (!peer) {
      if (!voiceRoomLeft()) return null; // no new connection above the limit
      peer = { id, pc: null, relay: false, retries: 0, audio: null, muted: false, micOff: false };
      peers.set(id, peer);
    }
    return peer;
  }

  function paint() {
    const list = [...peers.values()];
    people.style.display = list.length ? 'grid' : 'none';
    people.textContent = '';
    for (const peer of list) {
      const row = document.createElement('div');
      row.className = 'person';
      const label = document.createElement('span');
      label.className = 'pname';
      label.textContent = peer.micOff ? `${nameOf(peer.id)} (mic off)` : nameOf(peer.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ghost small';
      btn.textContent = peer.muted ? 'Unmute' : 'Mute';
      btn.setAttribute('aria-label', `${peer.muted ? 'Unmute' : 'Mute'} ${nameOf(peer.id)}`);
      btn.onclick = () => {
        peer.muted = !peer.muted;
        if (peer.audio) peer.audio.muted = peer.muted;
        paint();
      };
      row.append(label, btn);
      people.appendChild(row);
    }
    voiceBtn.textContent = micOn ? `Voice: on (${list.length + 1}/${MAX_VOICE})` : 'Voice: off';
    voiceBtn.classList.toggle('on', micOn);
    micBtn.hidden = !micOn;
    micBtn.textContent = micMuted ? 'Mic: muted' : 'Mic: on';
    micBtn.classList.toggle('on', micOn && !micMuted);
  }

  // ------------------------------------------------------------ voice (WebRTC)

  function dropConnection(peer) {
    if (peer.pc) {
      peer.pc.onicecandidate = peer.pc.ontrack = peer.pc.onconnectionstatechange = null;
      try {
        peer.pc.close();
      } catch {}
    }
    peer.pc = null;
    peer.relay = false;
    peer.retries = 0;
    if (peer.timer) clearTimeout(peer.timer);
    peer.timer = null;
    if (peer.audio) {
      peer.audio.srcObject = null;
      peer.audio = null;
    }
  }

  function dropPeer(id) {
    const peer = peers.get(id);
    if (!peer) return;
    dropConnection(peer);
    peers.delete(id);
    fullNoted.delete(id);
    paint();
  }

  function ensurePeer(id, relay) {
    const peer = peerRow(id);
    if (!peer || !micStream) return null;
    if (peer.pc && peer.relay === !!relay) return peer;
    // The relay-only setting cannot be changed on an old connection, so close
    // it and make a new one. The mute state of this player stays as it was.
    const keepMuted = peer.muted;
    const keepAudio = peer.audio;
    dropConnection(peer);
    if (keepAudio) keepAudio.srcObject = null;
    peer.muted = keepMuted;
    peer.relay = !!relay;
    const pc = new RTCPeerConnection(peerConfig(peer.relay));
    peer.pc = pc;
    for (const track of micStream.getTracks()) pc.addTrack(track, micStream);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) send('voice-ice', { to: id, candidate });
    };
    pc.ontrack = ({ streams }) => {
      if (peers.get(id) !== peer) return;
      if (peer.audio) peer.audio.srcObject = null;
      const audio = new Audio();
      audio.autoplay = true;
      audio.srcObject = streams[0];
      audio.muted = peer.muted;
      audio.play().catch(() => {});
      peer.audio = audio;
      say(`Voice connected with ${nameOf(id)}.`);
      paint();
    };
    pc.onconnectionstatechange = () => {
      if (peers.get(id) !== peer || peer.pc !== pc) return;
      if (pc.connectionState === 'failed') retryPeer(id);
      if (pc.connectionState === 'connected') {
        peer.retries = 0;
        if (peer.timer) clearTimeout(peer.timer);
        peer.timer = null;
        say(peer.relay ? `Voice with ${nameOf(id)} runs over the relay.` : `Voice connected with ${nameOf(id)}.`);
      }
    };
    // A blocked path can stay in "new" and never say that it failed. Say it here.
    if (peer.timer) clearTimeout(peer.timer);
    peer.timer = setTimeout(() => {
      if (peers.get(id) !== peer || peer.pc !== pc) return;
      if (pc.connectionState === 'connected') return;
      peer.retries = 2;
      giveUp(id);
    }, 20_000);
    return peer;
  }

  // Fallback one: throw away the failed connection and make a new one that may
  // use the relay only. The direct path is not offered again.
  // Fallback two: keep voice on but say that text chat still works.
  function giveUp(id) {
    say(`Voice with ${nameOf(id)} did not connect. Text chat still works.`);
  }

  async function beginRelayOffer(id) {
    await iceReady;
    if (!micStream || !peers.has(id)) return;
    if (!turnOnly().length) {
      giveUp(id);
      return;
    }
    say('Voice failed. Connecting over the relay…');
    try {
      const peer = ensurePeer(id, true);
      if (!peer) return;
      await peer.pc.setLocalDescription(await peer.pc.createOffer());
      send('voice-offer', { to: id, sdp: peer.pc.localDescription, relay: true, name });
    } catch {
      giveUp(id);
    }
  }

  async function retryPeer(id) {
    const peer = peers.get(id);
    if (!peer || !micStream) return;
    if (peer.retries >= 2) {
      giveUp(id);
      return;
    }
    peer.retries += 1;
    if (!peer.relay && playerId > id) {
      // Only the lower player id offers. Ask that player to start a relay call.
      say('Voice failed. Asking for a relay call…');
      send('voice-retry', { to: id });
      return;
    }
    await beginRelayOffer(id);
  }

  async function offerTo(id) {
    if (!micStream) return;
    const peer = peers.get(id) || peerRow(id);
    if (!peer) return;
    if (!peer.pc || peer.relay) ensurePeer(id, false);
    const current = peers.get(id);
    if (!current?.pc || current.pc.localDescription) return;
    try {
      await current.pc.setLocalDescription(await current.pc.createOffer());
      send('voice-offer', { to: id, sdp: current.pc.localDescription, name });
      say('Connecting voice…');
    } catch {
      say('Voice connection failed. Try again.');
    }
  }

  async function acceptOffer(id, sdp, relay, theirName) {
    if (!micStream) return;
    rememberName(id, theirName);
    if (relay) await iceReady;
    const peer = ensurePeer(id, relay);
    if (!peer) return;
    try {
      await peer.pc.setRemoteDescription(sdp);
      await peer.pc.setLocalDescription(await peer.pc.createAnswer());
      send('voice-answer', { to: id, sdp: peer.pc.localDescription, name });
    } catch {
      say('Voice connection failed. Try again.');
    }
  }

  // Both players know about each other. The lower player id makes the offer.
  function maybeOffer(id) {
    if (!micOn || !peers.has(id)) return;
    if (playerId >= id) return;
    const peer = peers.get(id);
    if (peer.pc && (peer.pc.localDescription || peer.pc.remoteDescription)) return;
    offerTo(id);
  }

  async function startVoice() {
    if (!navigator.mediaDevices?.getUserMedia) {
      say('This browser has no microphone access.');
      return;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      say('Microphone blocked. Allow the mic for this app.');
      return;
    }
    micOn = true;
    micMuted = false;
    fullNoted.clear();
    send('voice-join', { name });
    say('Voice on. Every player in the room can hear you.');
    paint();
  }

  function setMicMuted(muted) {
    if (!micStream) return;
    micMuted = muted;
    for (const track of micStream.getAudioTracks()) track.enabled = !muted;
    send('voice-mic', { muted });
    paint();
    say(muted ? 'Your mic is muted. Others still hear nothing from you.' : 'Your mic is on.');
  }

  function stopVoice() {
    send('voice-leave', {});
    micOn = false;
    micMuted = false;
    if (micStream) micStream.getTracks().forEach((track) => track.stop());
    micStream = null;
    for (const peer of [...peers.values()]) dropConnection(peer);
    peers.clear();
    paint();
    say('Voice off.');
  }

  // ------------------------------------------------------------ chat

  function sendText() {
    const text = input.value.trim().slice(0, 120);
    if (!text) return;
    if (!online) {
      say('Chat is not connected yet.');
      return;
    }
    if (sendRaw('chat', { name, text })) {
      addLine(name, text);
      input.value = '';
    }
  }

  chatBtn.onclick = () => {
    if (window.gcMenu) window.gcMenu.close();
    dock.classList.toggle('on');
    if (dock.classList.contains('on')) input.focus();
  };
  dock.querySelector('#closeChat').onclick = () => dock.classList.remove('on');
  dock.querySelector('#chatSend').onclick = sendText;
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') sendText();
  });
  voiceBtn.onclick = () => (micOn ? stopVoice() : startVoice());
  micBtn.onclick = () => setMicMuted(!micMuted);

  function handle(message) {
    if (message.type !== 'broadcast') return;
    if (message.userId === playerId) return;
    const data = message.data || {};
    const from = message.userId;

    if (message.event === 'chat') {
      rememberName(from, data.name);
      addLine(nameOf(from), String(data.text || '').slice(0, 120));
      paint();
      return;
    }
    if (message.event === 'voice-join') {
      if (!micOn) return;
      rememberName(from, data.name);
      // A big voice group would overload this phone. Say no and say why.
      if (!peerRow(from)) {
        if (!voiceRoomLeft()) {
          send('voice-full', { to: from, name });
          noteFull(nameOf(from), from);
        }
        paint();
        return;
      }
      // Answer with my own name, so the new player can name me. The lower id
      // then makes the offer, whichever of us joined last.
      send('voice-here', { to: from, name });
      paint();
      maybeOffer(from);
      return;
    }
    if (message.event === 'voice-here') {
      if (!micOn || data.to !== playerId) return;
      rememberName(from, data.name);
      if (!peerRow(from)) {
        if (!voiceRoomLeft()) {
          send('voice-full', { to: from, name });
          noteFull(nameOf(from), from);
        }
        paint();
        return;
      }
      paint();
      maybeOffer(from);
      return;
    }
    if (message.event === 'voice-full') {
      // Another player has no room for one more voice connection.
      if (data.to !== playerId) return;
      rememberName(from, data.name);
      noteFull(nameOf(from), from);
      return;
    }
    if (message.event === 'voice-leave') {
      dropPeer(from);
      return;
    }
    if (message.event === 'voice-mic') {
      const peer = peers.get(from);
      if (!peer) return;
      peer.micOff = !!data.muted;
      paint();
      return;
    }
    if (message.event === 'voice-offer') {
      if (!micOn || data.to !== playerId || playerId < from) return;
      // At the limit this phone takes no new connection, so it sends no answer.
      if (!peers.has(from) && !voiceRoomLeft()) {
        send('voice-full', { to: from, name });
        noteFull(nameOf(from), from);
        return;
      }
      acceptOffer(from, data.sdp, !!data.relay, data.name);
      return;
    }
    if (message.event === 'voice-answer') {
      const peer = peers.get(from);
      if (!peer?.pc || data.to !== playerId) return;
      peer.pc.setRemoteDescription(data.sdp).catch(() => say('Voice connection failed. Try again.'));
      return;
    }
    if (message.event === 'voice-ice') {
      const peer = peers.get(from);
      if (!peer?.pc || data.to !== playerId || !data.candidate) return;
      peer.pc.addIceCandidate(data.candidate).catch(() => {});
      return;
    }
    if (message.event === 'voice-retry') {
      // The other player failed too. This player starts the relay call.
      if (!micOn || data.to !== playerId || playerId > from) return;
      const peer = peerRow(from);
      if (peer) peer.retries = Math.max(peer.retries, 1);
      beginRelayOffer(from);
    }
  }

  addEventListener('pagehide', () => {
    if (micOn) send('voice-leave', {});
    if (micStream) micStream.getTracks().forEach((track) => track.stop());
  });

  // Read-only state for the multi-window test.
  window.gcVoice = () => ({
    me: String(playerId).slice(0, 8),
    micOn,
    micMuted,
    max: MAX_VOICE,
    relayKind,
    peers: [...peers.values()].map((peer) => ({
      id: String(peer.id).slice(0, 8),
      name: nameOf(peer.id),
      relay: peer.relay,
      state: peer.pc?.connectionState || 'none',
      muted: peer.muted,
      micOff: peer.micOff,
      hasAudio: !!peer.audio,
    })),
  });

  return {
    // The game calls this with its broadcast function when the socket is ready.
    attach(broadcast) {
      sendRaw = broadcast;
      online = true;
      if (micOn) {
        send('voice-join', { name });
        send('voice-mic', { muted: micMuted });
      }
    },
    detach() {
      online = false;
    },
    handle,
  };
}
