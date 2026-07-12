const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const resetBtn = document.getElementById('resetBtn');
const webcam = document.getElementById('webcam');
const overlay = document.getElementById('overlay');
const repCountEl = document.getElementById('repCount');
const pushupStateEl = document.getElementById('pushupState');
const formStateEl = document.getElementById('formState');
const emptyState = document.getElementById('emptyState');
const cameraHint = document.getElementById('cameraHint');
const recordList = document.getElementById('recordList');

const ctx = overlay.getContext('2d');

const state = {
  detector: null,
  stream: null,
  animationFrame: null,
  reps: 0,
  posture: 'top',
  downFrames: 0,
  upFrames: 0,
  angleWindow: [],
  activeSessionStart: null,
};

const cameraSupport = Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
const secureContext = window.isSecureContext;

const config = {
  scoreThreshold: 0.35,
  downAngle: 105,
  upAngle: 155,
  setupAngleThreshold: 120,
  setupBodyTiltThreshold: 0.8,
  minStableFrames: 3,
  maxAngleWindow: 5,
};

const historyStorageKey = 'pushupDetectorHistory';

function setStatus(text) {
  pushupStateEl.textContent = text;
}

function setFormStatus(text, isWarning = false) {
  formStateEl.textContent = text;
  formStateEl.style.color = isWarning ? 'var(--danger)' : 'var(--text)';
}

function resetCount() {
  if (state.reps > 0) {
    saveSessionRecord();
  }

  state.reps = 0;
  state.posture = 'top';
  state.downFrames = 0;
  state.upFrames = 0;
  state.angleWindow = [];
  state.activeSessionStart = state.stream ? new Date().toISOString() : null;
  repCountEl.textContent = '0';
  setStatus('Idle');
  setFormStatus('Waiting for pose');
}

function formatRecordTime(isoString) {
  return new Date(isoString).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function getStoredRecords() {
  try {
    const raw = localStorage.getItem(historyStorageKey);
    const records = raw ? JSON.parse(raw) : [];
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}

function renderHistory() {
  if (!recordList) {
    return;
  }

  const records = getStoredRecords();
  recordList.innerHTML = '';

  if (records.length === 0) {
    const emptyItem = document.createElement('li');
    emptyItem.className = 'record empty';
    emptyItem.textContent = 'No saved sessions yet.';
    recordList.appendChild(emptyItem);
    return;
  }

  records.forEach((record) => {
    const item = document.createElement('li');
    item.className = 'record';

    const title = document.createElement('span');
    title.className = 'record-title';
    title.textContent = `${record.reps} push-up${record.reps === 1 ? '' : 's'}`;

    const meta = document.createElement('span');
    meta.className = 'record-meta';
    meta.textContent = `${formatRecordTime(record.timestamp)} • ${record.durationMinutes} min`;

    item.appendChild(title);
    item.appendChild(meta);
    recordList.appendChild(item);
  });
}

function saveSessionRecord() {
  const timestamp = state.activeSessionStart || new Date().toISOString();
  const durationMinutes = Math.max(1, Math.round((Date.now() - new Date(timestamp).getTime()) / 60000));
  const nextRecord = {
    timestamp,
    reps: state.reps,
    durationMinutes,
  };

  const records = getStoredRecords();
  records.unshift(nextRecord);
  localStorage.setItem(historyStorageKey, JSON.stringify(records.slice(0, 10)));
  renderHistory();
}

function trackAngle(angle) {
  state.angleWindow.push(angle);
  if (state.angleWindow.length > config.maxAngleWindow) {
    state.angleWindow.shift();
  }

  return state.angleWindow.reduce((sum, value) => sum + value, 0) / state.angleWindow.length;
}

function updateCameraAvailability() {
  if (!cameraSupport) {
    startBtn.disabled = true;
    setStatus('Unavailable');
    setFormStatus('This browser does not support webcam access', true);
    if (cameraHint) {
      cameraHint.textContent = 'Your browser does not expose webcam APIs.';
    }
    return false;
  }

  if (!secureContext) {
    startBtn.disabled = true;
    setStatus('Blocked');
    setFormStatus('Open this app on localhost or https to use the camera', true);
    if (cameraHint) {
      cameraHint.textContent = 'Webcam access is blocked on insecure pages. Use localhost or https.';
    }
    return false;
  }

  if (cameraHint) {
    cameraHint.textContent = 'Open this page from localhost or https for webcam access.';
  }

  return true;
}

function resizeCanvas() {
  const rect = webcam.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;

  overlay.width = rect.width * scale;
  overlay.height = rect.height * scale;
  overlay.style.width = `${rect.width}px`;
  overlay.style.height = `${rect.height}px`;
}

function getPoint(pose, name) {
  return pose.keypoints.find((keypoint) => keypoint.name === name);
}

function angleBetweenPoints(a, b, c) {
  const ab = { x: a.x - b.x, y: a.y - b.y };
  const cb = { x: c.x - b.x, y: c.y - b.y };
  const dot = ab.x * cb.x + ab.y * cb.y;
  const magnitudeAb = Math.hypot(ab.x, ab.y);
  const magnitudeCb = Math.hypot(cb.x, cb.y);

  if (magnitudeAb === 0 || magnitudeCb === 0) {
    return null;
  }

  const cosine = Math.min(1, Math.max(-1, dot / (magnitudeAb * magnitudeCb)));
  return (Math.acos(cosine) * 180) / Math.PI;
}

function distanceBetweenPoints(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function isPushupSetup(shoulder, hip, knee) {
  const bodyAngle = angleBetweenPoints(shoulder, hip, knee);
  if (bodyAngle === null || bodyAngle < config.setupAngleThreshold) {
    return false;
  }

  const shoulderHipDistance = distanceBetweenPoints(shoulder, hip);
  const hipKneeDistance = distanceBetweenPoints(hip, knee);

  if (shoulderHipDistance === 0 || hipKneeDistance === 0) {
    return false;
  }

  const torsoTilt = Math.abs(shoulder.y - hip.y) / shoulderHipDistance;
  const thighTilt = Math.abs(hip.y - knee.y) / hipKneeDistance;

  return torsoTilt <= config.setupBodyTiltThreshold && thighTilt <= config.setupBodyTiltThreshold;
}

function drawPose(pose) {
  const scale = window.devicePixelRatio || 1;
  const rect = webcam.getBoundingClientRect();
  const scaleX = rect.width / webcam.videoWidth;
  const scaleY = rect.height / webcam.videoHeight;

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  pose.keypoints.forEach((keypoint) => {
    if (keypoint.score < config.scoreThreshold) {
      return;
    }

    const x = keypoint.x * scaleX;
    const y = keypoint.y * scaleY;
    ctx.beginPath();
    ctx.fillStyle = '#64d2ff';
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
  });
}

function updateCountFromPose(pose) {
  const leftShoulder = getPoint(pose, 'left_shoulder');
  const leftElbow = getPoint(pose, 'left_elbow');
  const leftWrist = getPoint(pose, 'left_wrist');
  const leftHip = getPoint(pose, 'left_hip');
  const leftKnee = getPoint(pose, 'left_knee');
  const rightShoulder = getPoint(pose, 'right_shoulder');
  const rightElbow = getPoint(pose, 'right_elbow');
  const rightWrist = getPoint(pose, 'right_wrist');
  const rightHip = getPoint(pose, 'right_hip');
  const rightKnee = getPoint(pose, 'right_knee');

  const leftConfidence = Math.min(leftShoulder?.score ?? 0, leftElbow?.score ?? 0, leftWrist?.score ?? 0, leftHip?.score ?? 0, leftKnee?.score ?? 0);
  const rightConfidence = Math.min(rightShoulder?.score ?? 0, rightElbow?.score ?? 0, rightWrist?.score ?? 0, rightHip?.score ?? 0, rightKnee?.score ?? 0);

  const candidates = [];

  if (leftConfidence >= config.scoreThreshold && leftShoulder && leftHip && leftKnee && isPushupSetup(leftShoulder, leftHip, leftKnee)) {
    const leftAngle = angleBetweenPoints(leftShoulder, leftElbow, leftWrist);
    if (leftAngle !== null) {
      candidates.push({ label: 'left', angle: leftAngle, confidence: leftConfidence });
    }
  }

  if (rightConfidence >= config.scoreThreshold && rightShoulder && rightHip && rightKnee && isPushupSetup(rightShoulder, rightHip, rightKnee)) {
    const rightAngle = angleBetweenPoints(rightShoulder, rightElbow, rightWrist);
    if (rightAngle !== null) {
      candidates.push({ label: 'right', angle: rightAngle, confidence: rightConfidence });
    }
  }

  let angle = null;
  let side = null;

  if (candidates.length === 1) {
    angle = candidates[0].angle;
    side = candidates[0].label;
  } else if (candidates.length > 1) {
    const weightedTotal = candidates.reduce((sum, candidate) => sum + candidate.angle * candidate.confidence, 0);
    const confidenceTotal = candidates.reduce((sum, candidate) => sum + candidate.confidence, 0);
    angle = weightedTotal / confidenceTotal;
    side = 'both';
  }

  if (angle === null) {
    state.downFrames = 0;
    state.upFrames = 0;
    state.angleWindow = [];
    state.posture = 'top';
    setStatus('Setup');
    setFormStatus('Hold a straight push-up plank first', true);
    return;
  }

  const smoothedAngle = trackAngle(angle);
  setFormStatus(`${side} elbow angle: ${Math.round(smoothedAngle)}°`);

  if (smoothedAngle <= config.downAngle) {
    state.downFrames += 1;
    state.upFrames = 0;
    setStatus('Down');
    if (state.downFrames >= config.minStableFrames) {
      state.posture = 'down';
    }
    return;
  }

  if (smoothedAngle >= config.upAngle) {
    state.upFrames += 1;
    state.downFrames = 0;
    setStatus('Up');

    if (state.posture === 'down' && state.upFrames >= config.minStableFrames) {
      state.reps += 1;
      repCountEl.textContent = String(state.reps);
      state.posture = 'top';
      state.upFrames = 0;
    }

    return;
  }

  state.downFrames = 0;
  state.upFrames = 0;
}

async function initDetector() {
  if (state.detector) {
    return state.detector;
  }

  await tf.setBackend('webgl');
  await tf.ready();

  state.detector = await poseDetection.createDetector(poseDetection.SupportedModels.MoveNet, {
    modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING,
  });

  return state.detector;
}

async function startCamera() {
  if (state.stream) {
    return;
  }

  if (!updateCameraAvailability()) {
    throw new Error('Camera requires a secure context');
  }

  state.stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: 'user',
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
    audio: false,
  });

  webcam.srcObject = state.stream;
  emptyState.classList.add('hidden');
  await webcam.play();
  resizeCanvas();

  if (!state.activeSessionStart) {
    state.activeSessionStart = new Date().toISOString();
  }

  stopBtn.disabled = false;
  startBtn.disabled = true;
  setStatus('Tracking');
  trackPose();
}

function stopCamera() {
  if (state.animationFrame) {
    cancelAnimationFrame(state.animationFrame);
    state.animationFrame = null;
  }

  if (state.reps > 0) {
    saveSessionRecord();
  }

  if (state.stream) {
    state.stream.getTracks().forEach((track) => track.stop());
    state.stream = null;
  }

  webcam.srcObject = null;
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  emptyState.classList.remove('hidden');
  stopBtn.disabled = true;
  startBtn.disabled = false;
  setStatus('Stopped');
  setFormStatus('Camera off');
}

async function trackPose() {
  if (!state.detector || !state.stream) {
    return;
  }

  if (!webcam.videoWidth || !webcam.videoHeight) {
    state.animationFrame = requestAnimationFrame(trackPose);
    return;
  }

  resizeCanvas();

  const poses = await state.detector.estimatePoses(webcam, { flipHorizontal: true });

  if (poses.length > 0) {
    drawPose(poses[0]);
    updateCountFromPose(poses[0]);
  } else {
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    setStatus('Searching');
    setFormStatus('No pose detected', true);
  }

  state.animationFrame = requestAnimationFrame(trackPose);
}

startBtn.addEventListener('click', async () => {
  try {
    setStatus('Loading model');
    setFormStatus('Preparing camera');
    await initDetector();
    await startCamera();
  } catch (error) {
    console.error(error);
    setStatus('Camera error');
    if (error && error.name === 'NotAllowedError') {
      setFormStatus('Camera permission was denied in the browser', true);
    } else if (error && error.name === 'NotFoundError') {
      setFormStatus('No webcam was found on this device', true);
    } else if (!secureContext) {
      setFormStatus('Open this app on localhost or https to use the camera', true);
    } else {
      const errorMessage = error && error.message ? `: ${error.message}` : '';
      setFormStatus(`Camera access failed (${error && error.name ? error.name : 'UnknownError'}${errorMessage})`, true);
    }
    stopBtn.disabled = true;
    startBtn.disabled = !updateCameraAvailability();
  }
});

stopBtn.addEventListener('click', stopCamera);
resetBtn.addEventListener('click', resetCount);
window.addEventListener('resize', resizeCanvas);

resetCount();
updateCameraAvailability();
renderHistory();
