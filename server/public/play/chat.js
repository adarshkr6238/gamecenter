// Text chat and voice chat for a two-player room. It uses the game's realtime
// connection, so a match holds one socket per player.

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
        <button id="micBtn" class="ghost mic" type="button">Voice: off</button>
        <button id="closeChat" class="ghost" type="button">Close</button>
      </div>
    </div>
    <div class="msgs" id="msgs"></div>
    <p class="hint" id="hint">Text is always on. Voice needs the microphone. A relay carries voice when the phones cannot reach each other.</p>
    <div class="row">
      <input id="chatText" maxlength="120" placeholder="Say something" />
      <button id="chatSend" type="button">Send</button>
    </div>`;
  document.body.appendChild(dock);

  const msgs = dock.querySelector('#msgs');
  const hint = dock.querySelector('#hint');
  const input = dock.querySelector('#chatText');
  const micBtn = dock.querySelector('#micBtn');

  let sendRaw = () => false;
  let online = false;
  let micOn = false;
  let micStream = null;
  let pc = null;
  let peerId = null;
  let remoteAudio = null;
  let iceServers = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  let relayKind = '';
  let retries = 0;

  // The Worker hands out STUN plus a TURN relay. Direct phone to phone comes
  // first; the relay takes over when that path is blocked.
  fetch('/api/ice')
    .then((response) => response.json())
    .then((body) => {
      if (Array.isArray(body?.result?.iceServers) && body.result.iceServers.length) iceServers = body.result.iceServers;
      relayKind = String(body?.result?.relay || '');
    })
    .catch(() => {});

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

  // ------------------------------------------------------------ voice (WebRTC)

  function closePeer() {
    if (pc) {
      pc.onicecandidate = pc.ontrack = pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {}
    }
    pc = null;
    peerId = null;
    if (remoteAudio) {
      remoteAudio.srcObject = null;
      remoteAudio = null;
    }
    if (micOn) say('Voice on. Waiting for the other player.');
  }

  function ensurePeer(theirId) {
    if (pc && peerId === theirId) return pc;
    closePeer();
    peerId = theirId;
    pc = new RTCPeerConnection({ iceServers });
    for (const track of micStream.getTracks()) pc.addTrack(track, micStream);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) send('voice-ice', { to: theirId, candidate });
    };
    pc.ontrack = ({ streams }) => {
      const audio = new Audio();
      audio.autoplay = true;
      audio.srcObject = streams[0];
      audio.play().catch(() => {});
      remoteAudio = audio;
      say('Voice connected.');
    };
    pc.onconnectionstatechange = () => {
      if (!pc) return;
      if (pc.connectionState === 'failed') retryWithRelay();
      if (pc.connectionState === 'connected') say('Voice connected.');
    };
    return pc;
  }

  // Fallback one: ask the browser for a new connection over the relay.
  // Fallback two: keep the microphone on but say that text chat still works.
  async function retryWithRelay() {
    if (!pc || !micStream) return;
    if (retries >= 2) {
      say('Voice did not connect. Use text chat. Text works on any network.');
      return;
    }
    retries += 1;
    say('Voice failed. Trying again over the relay…');
    try {
      await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
      send('voice-offer', { to: peerId, sdp: pc.localDescription });
    } catch {
      say('Voice did not connect. Use text chat. Text works on any network.');
    }
  }

  async function offerTo(theirId) {
    if (!micStream) return;
    const peer = ensurePeer(theirId);
    if (peer.localDescription) return;
    try {
      await peer.setLocalDescription(await peer.createOffer());
      send('voice-offer', { to: theirId, sdp: peer.localDescription });
      say('Connecting voice…');
    } catch {
      say('Voice connection failed. Try again.');
    }
  }

  async function acceptOffer(theirId, sdp) {
    if (!micStream) return;
    const peer = ensurePeer(theirId);
    try {
      await peer.setRemoteDescription(sdp);
      await peer.setLocalDescription(await peer.createAnswer());
      send('voice-answer', { to: theirId, sdp: peer.localDescription });
    } catch {
      say('Voice connection failed. Try again.');
    }
  }

  async function startMic() {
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
    retries = 0;
    micBtn.textContent = 'Voice: on';
    micBtn.classList.add('on');
    send('voice-join', {});
    say('Voice on. Waiting for the other player.');
  }

  function stopMic() {
    send('voice-leave', {});
    micOn = false;
    if (micStream) micStream.getTracks().forEach((track) => track.stop());
    micStream = null;
    closePeer();
    micBtn.textContent = 'Voice: off';
    micBtn.classList.remove('on');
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
  micBtn.onclick = () => (micOn ? stopMic() : startMic());

  function handle(message) {
    if (message.type !== 'broadcast') return;
    if (message.userId === playerId) return;
    const data = message.data || {};
    const from = message.userId;

    if (message.event === 'chat') {
      addLine(String(data.name || 'Player').slice(0, 20), String(data.text || '').slice(0, 120));
      return;
    }
    if (message.event === 'voice-join') {
      if (!micOn) return;
      if (playerId < from) offerTo(from);
      else send('voice-ready', {});
      return;
    }
    if (message.event === 'voice-ready') {
      if (micOn && playerId < from) offerTo(from);
      return;
    }
    if (message.event === 'voice-leave') {
      if (peerId === from) closePeer();
      return;
    }
    if (message.event === 'voice-offer') {
      if (!micOn || data.to !== playerId || playerId < from) return;
      acceptOffer(from, data.sdp);
      return;
    }
    if (message.event === 'voice-answer') {
      if (!pc || peerId !== from || data.to !== playerId) return;
      pc.setRemoteDescription(data.sdp).catch(() => say('Voice connection failed. Try again.'));
      return;
    }
    if (message.event === 'voice-ice') {
      if (!pc || peerId !== from || data.to !== playerId || !data.candidate) return;
      pc.addIceCandidate(data.candidate).catch(() => {});
    }
  }

  addEventListener('pagehide', () => {
    if (micOn) send('voice-leave', {});
    if (micStream) micStream.getTracks().forEach((track) => track.stop());
  });

  return {
    // The game calls this with its broadcast function when the socket is ready.
    attach(broadcast) {
      sendRaw = broadcast;
      online = true;
      if (micOn) send('voice-join', {});
    },
    detach() {
      online = false;
    },
    handle,
  };
}
