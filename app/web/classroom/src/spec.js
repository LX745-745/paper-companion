/**
 * 场景规格（scene spec）
 * 单一事实来源：房间尺寸、座位网格、课桌与黑板参数。UI 与渲染层都只读这里，
 * 不允许在渲染代码里另写一套坐标常量。
 *
 * 单位：1 单位 = 1 米，Y 轴向上。学生面向黑板（-Z 方向）。
 * 所有数值为概念仿真的近似尺寸，不代表真实设备图纸。
 */

export const ROOM = Object.freeze({
  width: 11.6,
  depth: 10.4,
  height: 3.6,
  wall: 0.12,
  // 地板到天花板净高
  floorY: 0,
});

export const GRID = Object.freeze({
  rows: 4,
  cols: 6,
  rowLabels: ['A', 'B', 'C', 'D'],
  pitchX: 1.6,
  pitchZ: 2.0,
  firstX: -4.0,
  firstZ: -2.6,
});

export const DESK = Object.freeze({
  width: 1.0,
  depth: 0.65,
  height: 0.72,
  topThickness: 0.05,
  screenInch: 7,
  chairOffsetZ: 0.62,
});

export const BOARD = Object.freeze({
  width: 7.4,
  height: 1.45,
  y: 0.98,
  z: -ROOM.depth / 2 + ROOM.wall / 2,
});

export const PODIUM = Object.freeze({
  width: 1.8,
  depth: 0.62,
  height: 0.86,
  x: -2.9,
  z: -4.2,
});

/** 视图预设：正交相机，位置 + 观察点 + zoom。
 *  overview 是默认主视图：接近俯视、略带倾角，能看到全部 24 个座位；
 *  top 为正俯视；iso 为较低角度的立体视角（渲染时隐藏靠近相机的墙）。
 */
export const VIEWS = Object.freeze({
  overview: { id: 'overview', label: '全景俯视', position: [2.6, 17.5, 6.4], target: [0, 0, 0.4], zoom: 1.0 },
  iso: { id: 'iso', label: '立体', position: [9.4, 8.4, 12.8], target: [0, 0.6, 0.8], zoom: 1.0 },
  top: { id: 'top', label: '正俯视', position: [0, 15.5, 0.75], target: [0, 0, 0.2], zoom: 1.0 },
});

export const VIEW_SIZE = 16.2;      // zoom=1 时纵向可见世界尺寸
export const ZOOM_RANGE = [0.65, 7.0];

function seatLabel(row, col) {
  return `第${row + 1}排 · 第${col + 1}列`;
}

/** 稳定座位 id：A1..D6（行前→后，列左→右）。 */
export const SEATS = Object.freeze(
  GRID.rowLabels.flatMap((letter, row) =>
    Array.from({ length: GRID.cols }, (_, col) => {
      const id = `${letter}${col + 1}`;
      return Object.freeze({
        id,
        row,
        col,
        letter,
        x: GRID.firstX + col * GRID.pitchX,
        z: GRID.firstZ + row * GRID.pitchZ,
        chairZ: GRID.firstZ + row * GRID.pitchZ + DESK.chairOffsetZ,
        label: seatLabel(row, col),
      });
    })
  )
);

export const SEAT_IDS = Object.freeze(SEATS.map((seat) => seat.id));

const SEAT_INDEX = new Map(SEATS.map((seat) => [seat.id, seat]));

export function seatById(id) {
  return SEAT_INDEX.get(id) || null;
}

export function isSeatId(id) {
  return SEAT_INDEX.has(id);
}

/**
 * 课桌设备 id 跟随座位而不是学生：换座时设备不换人。
 * 设备舱、屏幕、摄像头模式都挂在 deskId 上。
 */
export function deskIdOfSeat(seatId) {
  return `DESK-${seatId}`;
}

export const DESKS = Object.freeze(
  SEATS.map((seat) =>
    Object.freeze({
      id: deskIdOfSeat(seat.id),
      seatId: seat.id,
      x: seat.x,
      z: seat.z,
      yaw: 0,
      screen: `${DESK.screenInch}″ 竖向倾斜嵌入屏舱`,
      camera: '双节伸缩立柱 / 横臂 / 关节 / 单镜头',
    })
  )
);

export const SCENE_SPEC = Object.freeze({
  id: 'smart-classroom-demo-2026-11-16',
  title: '智慧课堂 · 三维仿真',
  subtitle: '俯视教室 · 24 座智慧课桌 · 演示数据',
  room: ROOM,
  grid: GRID,
  desk: DESK,
  board: BOARD,
  podium: PODIUM,
  seats: SEATS,
  desks: DESKS,
  views: VIEWS,
  viewSize: VIEW_SIZE,
  seatIds: SEAT_IDS,
  dataMode: 'demo',
  note: '概念仿真，不接入真实摄像头、板卡或学生数据。',
});