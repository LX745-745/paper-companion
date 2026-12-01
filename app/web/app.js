(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const role = location.pathname.slice(1) || "desktop";
  const pairing = location.hash.slice(1);
  const localSession = document.querySelector('meta[name="paper-desktop-session"]');
  const token = localSession ? localSession.content :
    /^[A-Za-z0-9_-]{32}$/.test(pairing) ? pairing : sessionStorage.getItem("paper-token:" + role);
  if (token) sessionStorage.setItem("paper-token:" + role, token);
  const desktop = role === "desktop";
  const board = role === "board";
  const openModelSettings = new URLSearchParams(location.search).get("settings") === "model";
  let modelSettingsFocused = false;
  let state, formVersion, editingTask, dirty = false, busy = false, online = false;
  let refreshNumber = 0;
  document.body.className = role;
  window.PaperWorkspace.mount();
  // In-page anchors must not replace a pairing link before it is read.
  if (token) history.replaceState(null, "", location.pathname + location.search);

  function message(text) { $("message").textContent = text; $("message").classList.add("visible"); clearTimeout(window.paperMessageTimer); window.paperMessageTimer=setTimeout(()=>$("message").classList.remove("visible"),5000); }

  async function request(path, options) {
    const config = options || {};
    config.headers = Object.assign({Authorization: "Bearer " + token}, config.headers);
    const response = await fetch(path, config);
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error);
    }
    return response;
  }

  function setConnection(connected) {
    online = connected;
    $("connection").textContent = connected ? "● 同步在线" : "连接未建立";
    $("connection").classList.toggle("offline", !connected);
    $("upload").disabled = !online || busy || !state || !state.title ||
      state.ai_status === "处理中" || !$("photo").files.length;
    $("create").querySelector("button").disabled = !online || busy || !!(state && state.title);
    $("edit").querySelectorAll("button[type=submit],button:not([type])").forEach(button => { button.disabled = !online || busy; });
    if (desktop) {
      $("model-settings").querySelector("button").disabled = !online || busy;
      $("delete").disabled = !online || busy || !state || !state.title;
      $("model-check").disabled = !online || busy || !state || !state.ai_enabled;
      const unavailable = !online || busy || !state || !state.ai_enabled || dirty || state.ai_status === "处理中";
      $("ocr").disabled = unavailable || !state.images.some(id => !state.photo_results[id]);
      $("grade").disabled = unavailable || !state.confirmed;
    }
  }

  function fillEditor() {
    ["source", "answer", "reference", "revision"].forEach(key => { $(key).value = state[key]; });
    formVersion = state.version;
    editingTask = state.id;
    dirty = false;
    $("edit").dataset.version = String(formVersion);
  }

  async function renderImages(current) {
    const figures = await Promise.all(current.images.map(async (id, index) => {
      const response = await request("/api/image/" + id);
      const figure = document.createElement("figure");
      const image = document.createElement("img");
      image.alt = "练习照片 " + (index + 1);
      image.className = "photo";
      image.src = URL.createObjectURL(await response.blob());
      const caption = document.createElement("figcaption");
      const result = current.photo_results[id];
      const labels = result ? [result.source && "题面", result.answer && "译文"].filter(Boolean) : [];
      caption.textContent = image.alt + " · " +
        (result ? labels.join("和") || "无法辨认" : "待识别");
      figure.appendChild(image);
      figure.appendChild(caption);
      if (result) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "查看识别内容";
        details.appendChild(summary);
        [result.source && "题面：" + result.source, result.answer && "译文：" + result.answer,
          result.note].filter(Boolean).forEach(text => {
          const paragraph = document.createElement("p");
          paragraph.textContent = text;
          details.appendChild(paragraph);
        });
        figure.appendChild(details);
      }
      return figure;
    }));
    const container = $("images");
    const old = current.id !== state.id || current.version !== state.version ? figures.map(figure => figure.firstChild) : container.querySelectorAll("img");
    Array.prototype.forEach.call(old, image => URL.revokeObjectURL(image.src));
    if (current.id === state.id && current.version === state.version) {
      container.textContent = "";
      figures.forEach(figure => container.appendChild(figure));
    }
  }

  function render(next) {
    if (state && next.version < state.version) return;
    const changed = !state || next.version !== state.version;
    state = next;
    $("title").textContent = state.title || "等待创建任务";
    $("summary").textContent = state.title ?
      [state.direction, state.stage, "任务 " + state.id, state.last_device && "最近采集：" + state.last_device].filter(Boolean).join(" · ") :
      "在电脑工作台创建一项翻译练习。";
    $("clock").textContent = duration(state.learning.seconds);
    if (desktop && changed) {
      $("create").hidden = !!state.title;
      $("existing").hidden = !state.title;
      if (editingTask && editingTask !== state.id && dirty) {
        sessionStorage.setItem("paper-recovery-draft", JSON.stringify({task:editingTask,source:$("source").value,answer:$("answer").value,reference:$("reference").value,revision:$("revision").value}));
        message("另一端已更换任务，原稿已暂存在本机恢复草稿中。");
      }
      if (!dirty || editingTask !== state.id) fillEditor();
      renderImages(state).catch(error => message(error.message));
    }
    if (desktop) {
      $("model-status").textContent = state.ai_enabled ?
        (state.model_status.error || (state.model_status.verified ? "模型实际调用验证成功。" : "已保存 API Key，尚未验证连接。")) :
        "请填写上述模型服务对应的 API Key。照片、校对和订正仍可保存。";
      $("model-settings").hidden = location.hostname !== "127.0.0.1";
      $("model-settings").querySelector("button").textContent = state.ai_enabled ? "更新本次 API Key" : "启用本次模型服务";
      if (openModelSettings && !modelSettingsFocused && !$("model-settings").hidden) {
        $("devices").scrollIntoView({block: "start"});
        $("model-key").focus();
        modelSettingsFocused = true;
      }
      renderLearning();
      if (changed) renderReview();
    }
    setConnection(true);
    window.PaperWorkspace.state(state, dirty);
  }

  function duration(value) {
    const seconds = Math.max(0, Math.floor(value || 0));
    return String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + ("0" + seconds % 60).slice(-2);
  }

  function renderLearning() {
    const learning = state.learning;
    $("daily").textContent = "今日 " + learning.samples + " 次采样 · " + (learning.active ? "正在观察" : "摄像头观察已停止");
    $("learning-summary").textContent = "正常模式 " + duration(learning.normal_seconds) + " · 坐姿模式 " +
      duration(learning.posture_seconds) + "。采样中姿态未见明显偏移 " + learning.counts.ok + " 次、可见偏移 " +
      learning.counts.adjust + " 次、无法判断 " + learning.counts.unclear + " 次。" +
      "今日云端调用 " + state.call_usage.used + "/" + state.call_usage.limit + "。以下为最近 30 条可见状态摘要。";
    const list = $("learning-records");
    list.textContent = "";
    const activities = {reading:"可见阅读", writing:"可见书写", away:"画面无人", other:"其他可见活动", unclear:"活动无法判断"};
    state.observations.forEach(item => {
      const row = document.createElement("p");
      const at = new Date(item.at * 1000).toLocaleTimeString("zh-CN", {timeZone:"Asia/Shanghai", hour:"2-digit", minute:"2-digit"});
      row.textContent = at + " · " + (item.mode === "posture" ? "坐姿模式" : "正常模式") + " · " +
        (activities[item.activity] || "活动未记录") + " · " + item.note;
      list.appendChild(row);
    });
  }

  function renderReview() {
    const meta = state.ai_meta;
    $("ai-status").textContent = [state.ai_status, state.ai_error, state.ocr_note,
      meta && meta.model + " · " + meta.elapsed_ms + " ms"].filter(Boolean).join(" · ");
    $("findings").textContent = "";
    if (state.review_summary) {
      const overview = document.createElement("p");
      overview.textContent = state.review_summary;
      $("findings").appendChild(overview);
    }
    state.review_items.forEach(item => {
      const row = document.createElement("article");
      row.className = "note";
      const fields = [item.uncertain ? "待人工核查" : item.issue,
        "原文：" + item.original, "译文：" + item.student, item.explain, "建议：" + item.suggested];
      fields.forEach(text => {
        const paragraph = document.createElement("p");
        paragraph.textContent = text;
        row.appendChild(paragraph);
      });
      $("findings").appendChild(row);
      row.classList.add("issue");
    });
  }

  async function poll() {
    const number = ++refreshNumber;
    try {
      const next = await (await request("/api/state")).json();
      if (number === refreshNumber) render(next);
    } catch (error) {
      if (number === refreshNumber) {
        setConnection(false);
        message(error.message);
      }
    }
  }

  async function mutate(path, options) {
    if (!online || busy) return false;
    busy = true;
    setConnection(true);
    try {
      const next = await (await request(path, options)).json();
      render(next);
      message("已同步");
      return true;
    } catch (error) {
      message(error.message);
      await poll();
      return false;
    } finally {
      busy = false;
      setConnection(online);
    }
  }

  function submit(path, data, version) {
    data.version = version;
    return mutate(path, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data)});
  }

  let previewUrl, captureTask;
  $("photo").onchange = function () {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    const file = this.files[0];
    captureTask = state && state.id;
    $("preview").hidden = !file;
    if (file) {
      previewUrl = URL.createObjectURL(file);
      $("preview").src = previewUrl;
    }
    $("receipt").textContent = file ? "照片待上传" : "请选择照片";
    setConnection(online);
  };

  $("upload").onclick = async function () {
    const file = $("photo").files[0];
    if (captureTask !== state.id) {
      message("当前任务已切换，请重新选择照片。");
      return;
    }
    if (await mutate("/api/image", {
      method: "POST", body: file,
      headers: {"Content-Type": file.type, "X-Task-Version": String(state.version)}
    })) {
      $("receipt").textContent = state.ai_enabled ? "照片已保存。请查看识别进度。" : "照片已保存。配置模型后可识别。";
      $("photo").value = "";
      setConnection(online);
    }
  };

  if (desktop) {
    $("model-check").onclick = () => mutate("/api/model-check", {method:"POST",
      headers:{"Content-Type":"application/json"}, body:"{}"});
    $("model-settings").onsubmit = async event => {
      event.preventDefault();
      const key = $("model-key").value.trim();
      if (/\s|[*•…]|\.{3}|^["']|["']$/.test(key)) {
        message("请粘贴完整 API Key，不带星号掩码、空格或引号。");
        return;
      }
      $("model-key").value = "";
      if (await mutate("/api/model-key", {method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({key:key})})) {
        await mutate("/api/model-check", {method:"POST", headers:{"Content-Type":"application/json"}, body:"{}"});
      }
    };
    $("create").onsubmit = async event => {
      event.preventDefault();
      if (state && await submit("/api/task", {action: "create", title: $("taskname").value, direction: $("direction").value}, state.version)) window.PaperWorkspace.show("photos",true);
    };
    $("edit").oninput = () => { dirty = true; setConnection(online); window.PaperWorkspace.state(state,dirty); };
    $("edit").onsubmit = async event => {
      event.preventDefault();
      if (await submit("/api/task", {
        action: "save", source: $("source").value, answer: $("answer").value,
        reference: $("reference").value, revision: $("revision").value
      }, formVersion)) { fillEditor(); setConnection(online); window.PaperWorkspace.state(state,dirty); }
    };
    $("reload").onclick = () => {
      if (!dirty || confirm("放弃本次未保存编辑？")) { fillEditor(); setConnection(online); window.PaperWorkspace.state(state,dirty); }
    };
    $("ocr").onclick = () => {
      submit("/api/ocr", {}, state.version);
    };
    $("grade").onclick = async () => { if (await submit("/api/review", {}, state.version)) window.PaperWorkspace.show("review",true); };
    $("delete").onclick = () => {
      if (confirm("删除此任务、照片和订正记录？")) submit("/api/task", {action: "delete"}, state.version);
    };
  }

  if (token) {
    addEventListener("beforeunload", event => { if (dirty) { event.preventDefault(); event.returnValue=""; } });
  poll();
    setInterval(poll, 2000);
    if (desktop) {
      request("/api/model-config").then(response => response.json()).then(config => {
        $("model-config").textContent = "";
        ["图片模型　" + config.vision_model, "文字模型　" + config.text_model,
          "Base URL　" + config.base_url].forEach(text => {
          const line = document.createElement("p");
          line.textContent = text;
          $("model-config").appendChild(line);
        });
      }).catch(error => message(error.message));
    }
  } else {
    setConnection(false);
    message("请从服务启动窗口获取此端的配对链接。");
  }
}());
