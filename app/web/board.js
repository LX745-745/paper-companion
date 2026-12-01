/* Layout can be refreshed independently of the running camera controller. */
(function () {
  "use strict";
  if (typeof window === "undefined" || !document.body || !document.querySelector) return;
  if (window.PaperBoardLayout) window.PaperBoardLayout.disconnect();
  const $ = id => document.getElementById(id);
  const observers = [], listeners = [];
  function section(id, className, html, parent) {
    if ($(id)) return $(id);
    const node = document.createElement("section");
    node.id = id; node.className = className; node.innerHTML = html;
    parent.appendChild(node);
    return node;
  }
  // Move only controls and messages. Keep feed elements and their sources intact.
  const normal = section("normal-details", "camera-details",
    '<div class="camera-meta"><span class="feed-state" id="normal-feed-state">相机准备中</span><span class="frame-note">完整取景</span></div>', $("vision"));
  normal.appendChild($("normal-notice"));
  const posture = section("posture-details", "camera-details",
    '<div class="baseline-row"><div><h2>坐姿基准</h2><p id="baseline-state">坐正后设为基准</p></div></div>', $("pose-panel"));
  posture.querySelector(".baseline-row").appendChild($("pose-calibrate"));
  posture.appendChild($("posture-notice"));
  const paper = section("paper-details", "camera-details", "", $("paper"));
  paper.appendChild($("paper-task-empty")); paper.appendChild($("paper-notice"));
  const summary = section("board-task-summary", "task-summary",
    '<div class="task-summary-heading"><h2>当前任务</h2><button id="goto-paper">拍摄纸面</button></div><strong id="active-task-name">等待电脑创建任务</strong><p id="active-task-stage"></p>', $("board-main"));
  $("board-main").insertBefore(summary, $("cloud-status"));
  if ($("frame-fit")) $("frame-fit").remove();
  document.body.removeAttribute("data-framing");
  document.body.dataset.layout = "proportional";
  function text(id, value) { if ($(id).textContent !== value) $(id).textContent = value; }
  function sync() {
    summary.hidden = $("review").getAttribute("aria-pressed") === "true";
    text("active-task-name", $("task").textContent);
    text("active-task-stage", $("stage").textContent);
    $("active-task-stage").hidden = !$("stage").textContent;
    $("goto-paper").disabled = $("task").textContent === "等待电脑创建任务";
    const button = $("pose-calibrate"), setting = button.textContent.indexOf("正在") !== -1;
    text("baseline-state", setting ? "保持坐正，正在记录" : button.textContent === "重设基准" ? "基准已建立" :
      button.disabled ? "请让头部和双肩完整入镜" : "坐正后，点右侧设为基准");
    const video = $("person-camera");
    text("normal-feed-state", video.videoWidth && !video.hidden ? "相机已就绪" : "相机准备中");
    if ($("posture-message").textContent === "坐正后，点右上角“设为基准”。")
      text("posture-message", "坐正后，点下方“设为基准”。");
  }
  function feedSize(event) {
    const node = event.target, width = node.videoWidth || node.naturalWidth, height = node.videoHeight || node.naturalHeight;
    if (width && height) node.parentNode.classList.toggle("tall-feed", height > width);
    sync();
  }
  ["task", "stage", "normal", "posture", "review", "pose-calibrate", "person-camera", "posture-message"].forEach(id => {
    const observer = new MutationObserver(sync);
    observer.observe($(id), {childList:true, characterData:true, subtree:true, attributes:true, attributeFilter:["aria-pressed", "disabled", "hidden"]});
    observers.push(observer);
  });
  ["person-camera", "camera", "pose-preview", "preview"].forEach(id => {
    const node = $(id), type = node.tagName === "VIDEO" ? "loadedmetadata" : "load";
    node.addEventListener(type, feedSize); listeners.push([node, type]);
    feedSize({target:node});
  });
  $("goto-paper").onclick = () => $("review").click();
  sync();
  window.PaperBoardLayout = {disconnect:function () {
    observers.forEach(observer => observer.disconnect());
    listeners.forEach(pair => pair[0].removeEventListener(pair[1], feedSize));
  }};
}());

(function () {
  "use strict";
  if (typeof window !== "undefined") {
    if (window.__paperBoardControllerStarted) return;
    window.__paperBoardControllerStarted = true;
  }
  const $ = id => document.getElementById(id);
  let mode = null, generation = 0, stream, state, connected = false, busy = false;
  let closing = false;
  let cameraTransition = Promise.resolve(), posePoll, poseToken, poseReady = false;
  let sampleTimer, inFlight = false, observing = false, learningSession, sessionReady = false, sessionBusy = false;
  let sessionTransition = Promise.resolve(), photo, photoUrl, photoTask;
  let baselineHinted = false, dismissedWarning = "", dismissedUntil = 0, currentWarning = "";
  const noticeTimers = {};
  const names = {normal:"正常模式", posture:"坐姿纠正", review:"拍照批改"};

  async function api(path, options) {
    const response = await fetch(path, options);
    let value;
    try { value = await response.json(); } catch (_) { throw new Error("连接暂不可用"); }
    if (!response.ok) throw new Error(value.error || "连接暂不可用");
    return value;
  }

  function notice(page, text, level, persistent) {
    clearTimeout(noticeTimers[page]);
    $(page + "-message").textContent = text;
    const panel = $(page + "-notice");
    panel.dataset.level = level || "info";
    panel.hidden = !text;
    if (text && !persistent) noticeTimers[page] = setTimeout(() => { panel.hidden = true; }, 6000);
  }

  function clearNotices() {
    ["normal", "posture", "paper"].forEach(page => notice(page, ""));
    currentWarning = dismissedWarning = "";
    dismissedUntil = 0;
  }

  function sessionId() {
    return Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(16)),
      value => ("0" + value.toString(16)).slice(-2)).join("");
  }

  function sessionRequest(session, action) {
    const result = sessionTransition.then(() => api("/api/learning-session", {method:"POST",
      headers:{"Content-Type":"application/json"}, body:JSON.stringify({id:session.id, mode:session.mode, action:action})}));
    sessionTransition = result.catch(() => {});
    return result;
  }

  async function syncLearning() {
    if (!observing || !connected || !learningSession || sessionBusy) return;
    const session = learningSession;
    sessionBusy = true;
    try {
      await sessionRequest(session, sessionReady ? "heartbeat" : "start");
      if (learningSession === session) sessionReady = true;
    } catch (_) {
      if (learningSession === session) {
        sessionReady = false;
        learningSession = {id:sessionId(), mode:mode};
      }
    } finally { sessionBusy = false; }
  }

  function schedule() {
    clearTimeout(sampleTimer);
    if (observing && mode !== "review") {
      sampleTimer = setTimeout(sample, Number($("interval").value) * 60000);
    }
  }

  function startObservation() {
    if (observing) return;
    observing = true;
    learningSession = {id:sessionId(), mode:mode};
    sessionReady = false;
    syncLearning();
    schedule();
  }

  function stopObservation() {
    const session = learningSession;
    observing = false;
    learningSession = null;
    sessionReady = false;
    clearTimeout(sampleTimer);
    if (session) sessionRequest(session, "stop").catch(() => {});
  }

  function controls(online) {
    connected = online;
    $("link").classList.toggle("offline", !online);
    $("link").setAttribute("aria-label", online ? "电脑已连接" : "电脑未连接");
    $("link").title = online ? "电脑已连接" : "电脑未连接";
    $("upload").disabled = !online || busy || !photo || !state || !state.id || state.ai_status === "处理中";
    $("snap").disabled = !stream || !state || !state.id || busy;
    if ($("paper-task-empty")) $("paper-task-empty").hidden = !!(state && state.id);
    if ($("cloud-status")) {
      const limited = state && state.call_usage && state.call_usage.used >= state.call_usage.limit;
      $("cloud-status").hidden = mode === "review" || (online && !limited);
      $("cloud-status-message").textContent = !online ? "电脑未连接，云端观察已暂停。本地坐姿仍可使用。" :
        "今日云端额度已用完。本地坐姿继续，云端采样暂停。";
      $("connection-retry").hidden = online;
    }
  }

  async function poll() {
    try {
      const next = await api("/api/state");
      if (!state || next.version >= state.version) {
        state = next;
        $("task").textContent = next.title || "等待电脑创建任务";
        $("stage").textContent = next.title ? [next.direction, next.stage].filter(Boolean).join(" · ") : "";
        controls(true);
        syncLearning();
      }
    } catch (_) { controls(false); }
    finally { setTimeout(poll, 2000); }
  }

  function clearPhoto() {
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    photo = photoUrl = photoTask = null;
    $("preview").removeAttribute("src");
    $("preview").hidden = true;
    $("retake").hidden = true;
    $("snap").hidden = false;
    if ($("upload-success")) $("upload-success").hidden = true;
    controls(connected);
  }

  function stopBrowserCamera() {
    if (stream) stream.getTracks().forEach(track => track.stop());
    stream = null;
    ["person-camera", "camera"].forEach(id => {
      $(id).srcObject = null;
      $(id).hidden = true;
    });
    $("snap").disabled = true;
  }

  function showPosePreview(token) {
    const preview = $("pose-preview");
    if (!token) {
      preview.hidden = true;
      preview.removeAttribute("src");
    } else {
      const url = "/api/pose/preview?stream=" + encodeURIComponent(token);
      if (preview.getAttribute("src") !== url) {
        preview.hidden = false;
        $("pose-loading").hidden = false;
        preview.src = url;
      }
    }
  }

  function feedError(current, message) {
    if (current !== generation) return;
    stopObservation();
    $("camera-error-message").textContent = message;
    $("camera-error").hidden = false;
    $("camera-retry").disabled = false;
  }

  async function openBrowserCamera(current, isPaper) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("相机不可用，请检查浏览器权限。");
    // Ask for a source at least as wide as the 800px panel so the preview is
    // downscaled, never upscaled. The camera may still deliver less.
    const next = await navigator.mediaDevices.getUserMedia({audio:false,
      video:{width:{ideal:isPaper ? 1920 : 1280}, height:{ideal:isPaper ? 1080 : 720}}});
    if (current !== generation) { next.getTracks().forEach(track => track.stop()); return; }
    stream = next;
    next.getVideoTracks()[0].onended = () => {
      if (current !== generation) return;
      stopBrowserCamera();
      feedError(current, "相机已断开，请检查连接。");
    };
    const video = $(isPaper ? "camera" : "person-camera");
    video.srcObject = next;
    video.muted = true;
    // Chromium 73 may suspend a display:none video before play() resolves.
    video.hidden = false;
    await video.play();
    if (current !== generation) return;
    video.hidden = false;
    $(isPaper ? "paper-loading" : "normal-loading").hidden = true;
    if (isPaper) controls(connected);
    else startObservation();
  }

  function postureWarning(result) {
    if (!result.pose || !result.calibrated || result.calibrating || !result.deviations || !result.deviations.length) {
      if (currentWarning) notice("posture", "");
      currentWarning = dismissedWarning = "";
      dismissedUntil = 0;
      return;
    }
    const seconds = result.deviation_seconds || 0;
    const level = seconds >= 10 ? "urgent" : result.adjust ? "warning" : "gentle";
    let message = result.deviations.indexOf("头部偏低") !== -1 ? "轻轻抬头，回到基准坐姿。" :
      result.deviations.indexOf("头部侧偏") !== -1 ? "头部有些侧偏，请坐正一点。" : "放平双肩，调整一下坐姿。";
    if (level === "warning") message = "请调整坐姿，回到刚才的基准。";
    if (level === "urgent") message = "已持续偏离，请先坐正再继续。";
    const key = level + ":" + message;
    if (key !== currentWarning || (key === dismissedWarning && Date.now() >= dismissedUntil)) {
      currentWarning = key;
      if (key !== dismissedWarning || Date.now() >= dismissedUntil) {
        dismissedWarning = "";
        notice("posture", message, level, true);
      }
    }
  }

  function displayPose(result) {
    poseToken = result.preview_token;
    showPosePreview(result.running ? result.preview_token : null);
    if (result.running && result.frames) $("pose-loading").hidden = true;
    $("pose-calibrate").disabled = !result.running || !result.pose || result.calibrating;
    $("pose-calibrate").textContent = result.calibrating ? "正在设定…" : result.calibrated ? "重设基准" : "设为基准";
    if (!result.running) {
      stopObservation();
      feedError(generation, "坐姿检测已停止，请重试。");
      return;
    }
    startObservation();
    if (!result.pose) {
      if (currentWarning) notice("posture", "");
      currentWarning = dismissedWarning = "";
      if (poseReady) notice("posture", "请让头部和双肩完整入镜。", "info");
      poseReady = false;
      return;
    }
    poseReady = true;
    if (!result.calibrated && !result.calibrating && !baselineHinted) {
      notice("posture", "坐正后，点下方“设为基准”。", "info");
      baselineHinted = true;
    }
    if (result.calibrating) return;
    postureWarning(result);
  }

  async function refreshPose(current) {
    if (current !== generation || mode !== "posture") return;
    try {
      const result = await api("/api/pose");
      if (current === generation && mode === "posture") displayPose(result);
    } catch (_) { feedError(current, "画面暂时中断，请重试。"); }
    finally {
      if (current === generation && mode === "posture") posePoll = setTimeout(() => refreshPose(current), 400);
    }
  }

  function switchMode(next, force) {
    if (closing) return;
    if (mode === next && !force) return;
    const current = ++generation;
    stopObservation();
    clearTimeout(posePoll);
    stopBrowserCamera();
    showPosePreview(null);
    clearPhoto();
    clearNotices();
    poseToken = null;
    poseReady = baselineHinted = false;
    mode = next;
    if (document.body) document.body.dataset.mode = next;
    $("settings-panel").hidden = true;
    $("settings-toggle").setAttribute("aria-expanded", "false");
    $("camera-error").hidden = true;
    ["normal", "posture", "review"].forEach(key => $(key).setAttribute("aria-pressed", key === mode));
    $("vision").hidden = mode !== "normal";
    $("pose-panel").hidden = mode !== "posture";
    $("paper").hidden = mode !== "review";
    $(mode === "normal" ? "normal-loading" : mode === "posture" ? "pose-loading" : "paper-loading").hidden = false;
    $("pose-calibrate").disabled = true;
    // Serialize all owners, including pending getUserMedia and native starts.
    // A late stream must be released before the next owner acquires the camera.
    cameraTransition = cameraTransition.catch(() => {}).then(async () => {
      if (current !== generation) return;
      await api("/api/pose/stop", {method:"POST"});
      if (current !== generation) return;
      if (mode === "posture") {
        const result = await api("/api/pose/start", {method:"POST"});
        if (current !== generation) return;
        displayPose(result);
        posePoll = setTimeout(() => refreshPose(current), 400);
      } else await openBrowserCamera(current, mode === "review");
    }).catch(error => {
      if (current === generation) {
        stopBrowserCamera();
        feedError(current, error.name === "NotAllowedError" ? "请允许相机访问，然后重试。" :
          error.name === "NotFoundError" ? "未找到相机，请检查连接。" : "相机暂不可用，请检查连接后重试。");
      }
    });
  }

  function frame(video, maximum) {
    if (!video || !video.videoWidth) return Promise.reject(new Error("画面未就绪"));
    const scale = Math.min(1, maximum / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) => canvas.toBlob(blob =>
      blob ? resolve(blob) : reject(new Error("无法生成照片")), "image/jpeg", 0.9));
  }

  function advice(result) {
    if (result.activity === "away") return "暂未看到你，请调整镜头。";
    if (result.posture === "adjust") return "坐直一些，放松双肩。";
    if (result.posture === "ok") return "姿态不错，继续保持。";
    return "暂时看不清，请调整镜头。";
  }

  async function sample() {
    if (!observing || mode === "review") return;
    const current = generation, session = learningSession, sampleMode = mode;
    const page = sampleMode === "posture" ? "posture" : "normal";
    if (inFlight || !connected || !state || !state.ai_enabled || !sessionReady) {
      if (!inFlight) notice(page, !connected ? "电脑未连接，暂无法分析。" : "请先在电脑配置模型。", "info");
      schedule();
      return;
    }
    if (state.call_usage && state.call_usage.used >= state.call_usage.limit) {
      if (!currentWarning) notice(page, "今日分析次数已用完。", "info");
      schedule();
      return;
    }
    const valid = () => current === generation && observing && learningSession === session && connected;
    inFlight = true;
    try {
      let blob;
      if (sampleMode === "posture") {
        const response = await fetch("/api/pose/raw?stream=" + encodeURIComponent(poseToken));
        if (!response.ok) throw new Error("原图未就绪");
        blob = await response.blob();
      } else blob = await frame($("person-camera"), 512);
      if (!valid()) return;
      const result = await api("/api/observe", {method:"POST", body:blob, headers:{
        "Content-Type":"image/jpeg", "X-Sample-Mode":sampleMode, "X-Observation-Session":session.id}});
      if (!valid()) return;
      await api("/api/observation", {method:"POST", body:JSON.stringify({id:result.id, session:session.id}),
        headers:{"Content-Type":"application/json"}});
      if (valid() && !currentWarning) notice(page, advice(result), result.posture === "adjust" ? "gentle" : "info");
    } catch (_) {
      if (valid() && !currentWarning) notice(page, "本次分析未完成，稍后再试。", "info");
    } finally {
      inFlight = false;
      if (observing) schedule();
    }
  }

  ["normal", "posture", "review"].forEach(key => $(key).onclick = () => switchMode(key));
  $("app-close").onclick = async () => {
    if (closing) return;
    closing = true;
    $("app-close").disabled = true;
    $("app-close").textContent = "关闭中…";
    try {
      await api("/api/app/close", {method:"POST"});
      generation++;
      clearTimeout(posePoll);
      stopObservation();
      showPosePreview(null);
      stopBrowserCamera();
    } catch (_) {
      closing = false;
      $("app-close").disabled = false;
      $("app-close").textContent = "关闭";
      notice(mode === "normal" ? "normal" : mode === "posture" ? "posture" : "paper", "关闭未完成，请重试。", "info");
    }
  };
  $("settings-toggle").onclick = () => {
    $("settings-panel").hidden = !$("settings-panel").hidden;
    $("settings-toggle").setAttribute("aria-expanded", String(!$("settings-panel").hidden));
  };
  $("interval").onchange = schedule;
  $("camera-retry").onclick = () => switchMode(mode, true);
  ["normal", "posture", "paper"].forEach(page => $(page + "-dismiss").onclick = () => {
    $(page + "-notice").hidden = true;
    clearTimeout(noticeTimers[page]);
    if (page === "posture" && currentWarning) {
      dismissedWarning = currentWarning;
      dismissedUntil = Date.now() + 10000;
    }
  });
  $("pose-preview").onload = () => {
    if (mode === "posture" && poseToken) {
      $("pose-preview").hidden = false;
      $("pose-loading").hidden = true;
    }
  };
  $("pose-preview").onerror = () => {
    if (mode === "posture") feedError(generation, "画面暂时中断，请重试。");
  };
  $("pose-calibrate").onclick = () => {
    const current = generation;
    $("pose-calibrate").disabled = true;
    notice("posture", "请保持坐正，正在记录基准。", "info");
    cameraTransition = cameraTransition.catch(() => {}).then(async () => {
      if (current !== generation || mode !== "posture") return;
      const result = await api("/api/pose/calibrate", {method:"POST"});
      if (current === generation) displayPose(result);
    }).catch(() => { if (current === generation) notice("posture", "基准未设好，请再试一次。", "info"); });
  };
  $("retake").onclick = () => { clearPhoto(); $("camera").hidden = false; controls(connected); };
  $("snap").onclick = async () => {
    const current = generation, task = state && state.id;
    if (!task) { notice("paper", "请先在电脑创建翻译任务。", "info"); return; }
    try {
      const blob = await frame($("camera"), 1920);
      if (current !== generation || mode !== "review") return;
      clearPhoto();
      photo = blob;
      photoTask = task;
      photoUrl = URL.createObjectURL(blob);
      $("preview").src = photoUrl;
      $("preview").hidden = false;
      $("camera").hidden = true;
      $("snap").hidden = true;
      $("retake").hidden = false;
      if (!task) notice("paper", "请先在电脑创建翻译任务。", "info");
      controls(connected);
    } catch (_) { if (current === generation) notice("paper", "拍照未完成，请重试。", "info"); }
  };
  $("upload").onclick = async () => {
    if (busy || !photo || !state || photoTask !== state.id) {
      notice("paper", "任务已变更，请重新拍照。", "info");
      return;
    }
    const current = generation, uploading = photo;
    busy = true;
    controls(connected);
    try {
      const next = await api("/api/image", {method:"POST", body:uploading,
        headers:{"Content-Type":"image/jpeg", "X-Task-Version":String(state.version)}});
      if (current !== generation || mode !== "review") return;
      state = next;
      clearPhoto();
      $("camera").hidden = false;
      controls(connected);
      notice("paper", "照片已保存，请在电脑核对。", "info");
      if ($("upload-success")) $("upload-success").hidden = false;
    } catch (_) {
      if (current === generation) notice("paper", "上传未完成，请重试。", "info");
    } finally { busy = false; controls(connected); }
  };
  if ($("settings-close")) $("settings-close").onclick = () => { $("settings-panel").hidden = true; $("settings-toggle").setAttribute("aria-expanded", "false"); };
  if ($("connection-retry")) $("connection-retry").onclick = () => { location.reload(); };
  if ($("capture-next")) $("capture-next").onclick = () => { clearPhoto(); $("camera").hidden = false; controls(connected); };
  addEventListener("keydown", event => {
    if (event.key === "Escape") {
      $("settings-panel").hidden = true;
      $("settings-toggle").setAttribute("aria-expanded", "false");
    }
  });
  addEventListener("pagehide", () => {
    generation++;
    if (learningSession) navigator.sendBeacon("/api/learning-session",
      JSON.stringify({id:learningSession.id, mode:learningSession.mode, action:"stop"}));
    navigator.sendBeacon("/api/pose/stop");
    showPosePreview(null);
    stopBrowserCamera();
    stopObservation();
  });
  poll();
  switchMode("normal");
}());
