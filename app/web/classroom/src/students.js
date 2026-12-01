/**
 * 24 名虚构演示学生 + 四类记录（学习状态 / 坐姿 / 拍题 / 错误总结）。
 *
 * 约束：
 * 1. 所有记录都带 studentId，查询只能按 studentId 取，禁止按座位下标取学生。
 * 2. 数据完全静态、可复现：时间使用固定字符串，不调用 Date.now() / Math.random()。
 * 3. 姿态是演示用的视觉提示，不是心理专注度或医学结论。
 */

export const DEMO_CLOCK = '10:20';
export const DEMO_DATE = '2026-11-16';

function clock(minutesFrom0830) {
  const total = (8 * 60 + 30 + minutesFrom0830) % (24 * 60);
  const hh = String(Math.floor(total / 60)).padStart(2, '0');
  const mm = String(total % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

const LEARNING_LABELS = {
  focus: '专注学习',
  practice: '自主练习',
  discuss: '小组讨论',
  offline: '离线',
  leave: '未到校',
};

const SUBJECT_TASK = {
  数学: '二次函数与几何综合 · 分层练习 B 组',
  英语: 'Unit 5 定语从句 · 限时阅读',
  物理: '浮力与压强 · 实验数据分析',
  语文: '文言文实词 · 语病专项',
};

/** 每个 profile: [姓名, 学号, 座位(null=未排座), 状态, 主科目, 姿态等级] */
const PROFILES = [
  ['陈星宇', '20240301', 'A1', 'focus', '数学', 'good'],
  ['林知夏', '20240302', 'A2', 'practice', '英语', 'good'],
  ['周予安', '20240303', 'A3', 'discuss', '物理', 'good'],
  ['苏念', '20240304', 'A4', 'focus', '语文', 'good'],
  ['顾清和', '20240305', 'A5', 'practice', '数学', 'lean'],
  ['沈亦舟', '20240306', null, 'leave', '英语', 'unknown'],
  ['许南乔', '20240307', 'B1', 'focus', '英语', 'good'],
  ['江晚晴', '20240308', 'B2', 'focus', '数学', 'tilt'],
  ['郑一诺', '20240309', 'B3', 'practice', '物理', 'good'],
  ['唐亦可', '20240310', 'B4', 'focus', '语文', 'good'],
  ['白景行', '20240311', 'B5', 'discuss', '英语', 'good'],
  ['程嘉树', '20240312', 'B6', 'offline', '数学', 'unknown'],
  ['聂书言', '20240313', 'C1', 'focus', '物理', 'good'],
  ['方若彤', '20240314', 'C2', 'practice', '数学', 'good'],
  ['邵明远', '20240315', 'C3', 'focus', '语文', 'lean'],
  ['黎星野', '20240316', 'C4', 'focus', '英语', 'good'],
  ['韩清越', '20240317', 'C5', 'discuss', '数学', 'good'],
  ['崔予希', '20240318', 'C6', 'offline', '物理', 'unknown'],
  ['陆知微', '20240319', 'D1', 'focus', '语文', 'good'],
  ['罗嘉禾', '20240320', 'D2', 'practice', '英语', 'away'],
  ['温行舟', '20240321', 'D3', 'focus', '数学', 'lean'],
  ['韦念安', '20240322', 'D4', 'focus', '物理', 'good'],
  ['段清川', '20240323', 'D5', 'offline', '英语', 'unknown'],
  ['谢语桐', '20240324', null, 'leave', '语文', 'unknown'],
];

/** 拍题题库：题目纸面 → 识别 → 批改 → 订正。 */
const PHOTO_POOL = [
  {
    subject: '数学',
    question: '已知二次函数 y = x² − 4x + 3，求顶点坐标与对称轴。',
    ocr: 'y = x² − 4x + 3，求顶点坐标与对称轴。解：对称轴 x = −2，顶点 (−2, −1)。',
    feedback: '配方结果应为 y = (x − 2)² − 1；对称轴 x = 2，顶点 (2, −1)。原答符号取反。',
    correction: 'y = (x − 2)² − 1，对称轴 x = 2，顶点 (2, −1)。',
    status: '已订正',
    error: '二次函数配方符号',
  },
  {
    subject: '数学',
    question: '在 △ABC 中，D、E 分别是 AB、AC 上的点，DE ∥ BC，AD = 2，DB = 3，求 DE : BC。',
    ocr: '因为 DE∥BC，所以 DE:BC = AD:AB = 2:3。',
    feedback: '思路正确；AB = AD + DB = 5，比例应为 2:5，漏加 DB。',
    correction: 'DE : BC = AD : AB = 2 : 5。',
    status: '待订正',
    error: '相似比漏算整段',
  },
  {
    subject: '英语',
    question: '改错：The book who I borrowed yesterday is very interesting.',
    ocr: 'The book who I borrowed yesterday is very interesting.',
    feedback: '先行词 book 指物，关系代词作宾语，应使用 that 或 which，可省略。',
    correction: 'The book (that / which) I borrowed yesterday is very interesting.',
    status: '已订正',
    error: '定语从句关系代词',
  },
  {
    subject: '英语',
    question: '选词填空：Although it was raining, they ___ (keep) working in the field.',
    ocr: 'Although it was raining, they keep working in the field.',
    feedback: '主句时态应与从句一致，用一般过去时 kept。',
    correction: 'Although it was raining, they kept working in the field.',
    status: '已批改',
    error: '时态一致',
  },
  {
    subject: '物理',
    question: '一木块体积 200 cm³，浸没在水中，求浮力（g 取 10 N/kg）。',
    ocr: 'F浮 = ρgV = 1.0×10³ × 10 × 200 = 2×10⁶ N。',
    feedback: '体积未换算为 m³：200 cm³ = 2×10⁻⁴ m³，浮力应为 2 N。',
    correction: 'F浮 = ρ水 g V排 = 1.0×10³ × 10 × 2×10⁻⁴ = 2 N。',
    status: '待订正',
    error: '单位换算',
  },
  {
    subject: '物理',
    question: 'R₁ = 6 Ω 与 R₂ = 3 Ω 并联接在 6 V 电源上，求干路电流。',
    ocr: 'R并 = 6 + 3 = 9 Ω，I = U/R = 6/9 ≈ 0.67 A。',
    feedback: '并联电阻公式应为 1/R并 = 1/R₁ + 1/R₂，R并 = 2 Ω，干路电流 3 A。',
    correction: 'R并 = 2 Ω，I = U / R并 = 6 / 2 = 3 A。',
    status: '已订正',
    error: '并联电阻公式',
  },
  {
    subject: '语文',
    question: '解释加点词：「学而时习之，不亦说乎」中的「说」。',
    ocr: '说：说话。',
    feedback: '「说」通「悦」，愉快。此处为通假字，需结合语境。',
    correction: '说：同「悦」，愉快、高兴。',
    status: '已订正',
    error: '通假字',
  },
  {
    subject: '语文',
    question: '修改病句：通过这次活动，使我明白了合作的重要性。',
    ocr: '通过这次活动，使我明白了合作的重要性。',
    feedback: '「通过……使……」造成主语残缺，删去「通过」或「使」。',
    correction: '这次活动使我明白了合作的重要性。',
    status: '已批改',
    error: '成分残缺',
  },
];

const POSTURE_META = {
  good: { label: '坐姿平稳', note: '近 15 分钟未见明显偏移。', attention: false },
  lean: { label: '轻度前倾', note: '上身略向桌面靠近，可提醒间歇抬头放松。', attention: true },
  tilt: { label: '身体侧倾', note: '躯干向一侧偏移，可微调椅面与桌面距离。', attention: true },
  away: { label: '暂离座位', note: '当前画面未检测到在位，采样继续但不作判定。', attention: true },
  unknown: { label: '暂无采样', note: '该设备当前离线，未产生坐姿采样。', attention: false },
};

const TIMELINE_LABELS = ['进入课堂', '开始当前任务', '提交一次拍题', '完成阶段练习'];

function buildPhotos(index, studentNo, seatId, status) {
  const count = seatId === null ? 0 : 2 + (index % 2);
  const photos = [];
  for (let k = 0; k < count; k += 1) {
    const pool = PHOTO_POOL[(index * 2 + k * 3) % PHOTO_POOL.length];
    const minutes = 18 + index * 4 + k * 37;
    const statusPick =
      status === 'offline' && k === 0
        ? pool.status
        : k === 0
          ? pool.status
          : index % 4 === 0
            ? '待订正'
            : '已批改';
    photos.push({
      id: `ph-${studentNo}-${k + 1}`,
      studentId: `stu-${studentNo}`,
      time: clock(minutes),
      subject: pool.subject,
      question: pool.question,
      ocr: pool.ocr,
      feedback: pool.feedback,
      correction: pool.correction,
      status: statusPick,
      score: 6 + ((index + k) % 5),
      errorCategory: pool.error,
      paperNo: `第 ${String.fromCharCode(65 + (index % 4))}-${k + 1} 题`,
    });
  }
  return photos;
}

function buildErrors(photos) {
  const groups = new Map();
  for (const photo of photos) {
    if (photo.status === '已订正' && photo.score >= 9) continue;
    const current = groups.get(photo.errorCategory) || { count: 0, related: [] };
    current.count += 1;
    if (current.related.length < 2) current.related.push(photo.id);
    groups.set(photo.errorCategory, current);
  }
  const advice = {
    二次函数配方符号: '配方后先写顶点式，再读对称轴，避免符号反号。',
    相似比漏算整段: '先标出整段长度，再写对应边比例，最后约分。',
    定语从句关系代词: '先判先行词指人还是指物，再看从句缺主语还是宾语。',
    时态一致: '圈出时间状语，主从句时态一起核对。',
    单位换算: '做题第一步统一到国际单位，体积注意 1 cm³ = 10⁻⁶ m³。',
    并联电阻公式: '并联先求倒数和，再取倒数；可用「小于任一支路」快速自检。',
    通假字: '文言实词先看句式与语境，再考虑通假。',
    成分残缺: '遇到「通过……使……」，先删介词或使动词补主语。',
  };
  return Array.from(groups, ([name, value]) => ({
    name,
    count: value.count,
    suggestion: advice[name] || '回到原题重做一遍，并写出关键步骤。',
    related: value.related,
  })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
}

function buildStudent(profile, index) {
  const [name, studentNo, seatId, status, subject, postureLevel] = profile;
  const studentId = `stu-${studentNo}`;
  const photos = buildPhotos(index, studentNo, seatId, status);
  const posture = POSTURE_META[postureLevel];
  const online = status !== 'offline' && status !== 'leave';
  const samples = online
    ? Array.from({ length: 5 }, (_, k) => ({
        time: clock(35 + index * 2 + k * 15),
        level: k === 4 ? postureLevel : k % 3 === 0 ? (postureLevel === 'good' ? 'lean' : 'good') : postureLevel,
      }))
    : [];

  const timeline = [
    { time: clock(index * 2), label: TIMELINE_LABELS[0], detail: `座位 ${seatId || '未排座'} · 设备 DESK-${seatId || '—'}` },
    { time: clock(12 + index * 3), label: TIMELINE_LABELS[1], detail: SUBJECT_TASK[subject] },
    {
      time: clock(18 + index * 4 + 37),
      label: photos.length ? TIMELINE_LABELS[2] : TIMELINE_LABELS[3],
      detail: photos.length ? `${photos[0].subject} · ${photos[0].paperNo}` : '暂无拍题记录',
    },
  ];

  return {
    id: studentId,
    studentNo,
    name,
    seatId,
    attendance: seatId ? 'present' : 'leave',
    online,
    learningStatus: LEARNING_LABELS[status],
    learning: {
      status: LEARNING_LABELS[status],
      subject,
      task: SUBJECT_TASK[subject],
      progress: status === 'leave' ? 0 : 35 + ((index * 7) % 60),
      since: clock(10 + index * 2),
      timeline,
      lastSync: online ? clock(30 + index) : clock(-40 + index),
    },
    posture: {
      level: postureLevel,
      label: posture.label,
      note: posture.note,
      attention: posture.attention,
      paused: false,
      samples,
      disclaimer: '姿态为演示数据的视觉提示，不推断心理专注度，也不作医学判断。',
    },
    photos,
    errors: {
      updatedAt: clock(40 + index * 2),
      categories: buildErrors(photos),
      note: '错误分类由演示拍题记录汇总，仅用于展示交互。',
    },
  };
}

export const STUDENTS = Object.freeze(PROFILES.map((profile, index) => Object.freeze(buildStudent(profile, index))));

export const STUDENT_BY_ID = new Map(STUDENTS.map((student) => [student.id, student]));

export function getStudent(studentId) {
  return STUDENT_BY_ID.get(studentId) || null;
}

/** 默认座位映射：由学生的初始 seatId 生成；空座为 null。 */
export function buildDefaultAssignments(seatIds) {
  const assignments = Object.fromEntries(seatIds.map((seatId) => [seatId, null]));
  for (const student of STUDENTS) {
    if (student.seatId && assignments[student.seatId] === null) {
      assignments[student.seatId] = student.id;
    }
  }
  return assignments;
}