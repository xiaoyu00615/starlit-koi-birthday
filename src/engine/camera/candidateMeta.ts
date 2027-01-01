import type { PathCandidateId } from './candidate';

/**
 * 候选身份目录（G22 模块化拆分自 CameraPathCandidates.ts）：
 * label/policy/note 的单一清单，证据与 UI 共用。
 * G4/G5 控制点间距常量与路径构造同源，在此镜像数值。
 */

export type PathCandidateMeta = {
  readonly id: PathCandidateId;
  readonly label: string;
  readonly pathPolicy: string;
  readonly forwardPolicy: 'instant-tangent' | 'path-tangent' | 'look-field';
  readonly controlSpacing: number;
  readonly note: string;
};

const G4_CONTROL_SPACING = 6;
const G5_CONTROL_SPACING = G4_CONTROL_SPACING;

/** 三个候选的身份（证据与 UI 共用的唯一清单）。 */
export const PATH_CANDIDATES: readonly PathCandidateMeta[] = [
  {
    id: 'G2',
    label: 'G2 连续伴轨（对照）',
    pathPolicy: 'rail+companion',
    forwardPolicy: 'instant-tangent',
    controlSpacing: 0,
    note: '历史基线（Lab 对照）。',
  },
  {
    id: 'G4',
    label: 'G4 等弧长样条（星轨不变）',
    pathPolicy: `spline(${G4_CONTROL_SPACING}u)`,
    forwardPolicy: 'path-tangent',
    controlSpacing: G4_CONTROL_SPACING,
    note: '只改镜头自身路径。',
  },
  {
    id: 'G5',
    label: 'G5 样条 + 前视弦',
    pathPolicy: `spline(${G5_CONTROL_SPACING}u)`,
    forwardPolicy: 'look-field',
    controlSpacing: G5_CONTROL_SPACING,
    note: '路径与前视方向同时优化。',
  },
  {
    id: 'G7',
    label: 'G7 电影式独立路径',
    pathPolicy: 'cinematic-spline',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '正式默认。不采样金轨：独立弧线 + 自身弧长定时长 + 曲率降速 + 目标吸引前视。',
  },
  {
    id: 'G8',
    label: 'G8 外圈变速（实验）',
    pathPolicy: 'outer-arc-variable-speed',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：外圈大半径转弯 + 距离/曲率变速剖面 + 方向场端点对齐、按时间均匀转头。',
  },
  {
    id: 'G9',
    label: 'G9 全程外圈·边飞边转（实验）',
    pathPolicy: 'clothoid-outer-arc',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：航向积分外圈弧全程不抄近道 + 余弦调制角速度边飞边转，时长以效果为准。',
  },
  {
    id: 'G10',
    label: 'G10 轨道过山车（实验）',
    pathPolicy: 'global-track-roller-coaster',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：平滑外圈轨道常显，沿轨经过中间站、返回沿线走回，弯道减速直道加速。',
  },
  {
    id: 'G11',
    label: 'G11 少弯折轨道（实验）',
    pathPolicy: 'outer-loop-track',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：大外圈缓弯闭环包络七星（总曲率约 G10 一半、转弯不反向），停靠点双向一致，沿较短弧行进。',
  },
  {
    id: 'G12',
    label: 'G12 新摄影机核心（实验）',
    pathPolicy: 'dual-lane-mainline-core',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：单主线常显 + 内部去/回双车道（返回走回程车道）+ jerk 受限新核心；开发者调试视图常驻 Camera Lab。正式默认仍 G7。',
  },
  {
    id: 'G13',
    label: 'G13 随机图案·边飞边转（实验）',
    pathPolicy: 'dual-lane-random-pattern-core',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：七顶点种子随机图案 + 边飞边转（鼠标视差平滑淡出）+ 距离缩放限速（近短时、远可慢）+ 终局拉远全景、沿已有线路返回。正式默认仍 G7。',
  },
  {
    id: 'G14',
    label: 'G14 终局拉起·出发即动（实验）',
    pathPolicy: 'dual-lane-random-pattern-core',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：G13 随机图案 + 终局垂直长轴抬高 42° 拉起（全轨张开、竖屏星链竖置）+ ribbon 主线/金轨远距离可见 + 出发即动（点击预规划、转头进度前移）。正式默认仍 G7。',
  },
  {
    id: 'G15',
    label: 'G15 无尖角图案·终局拉起（实验）',
    pathPolicy: 'dual-lane-random-pattern-core',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：G14 全部行为（终局拉起/ribbon/出发即动）+ 无尖角随机图案：低频谐波脊线生成，顶点内角≥128°、金轨 2u 转角≤30°、金轨最小半径≥4u、主线最小半径≥11u 硬约束。正式默认仍 G7。',
  },
  {
    id: 'G16',
    label: 'G16 八字回程·沿节点路线（实验）',
    pathPolicy: 'figure-eight-node-route',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：无外部大圈，唯一主线=连接01–07的节点路线（C2样条脊线）常显；相机沿路线本身逐星飞行，去程一侧、终点交叉到对面车道回程、起点再交叉接回成八字环；无尖角图案/终局拉起/出发即动/调试多线保留。正式默认仍 G7。',
  },
  {
    id: 'G17',
    label: 'G17 贝塞尔变速·大角度速度感（实验）',
    pathPolicy: 'figure-eight-bezier-speed',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：G16 八字回程保留；每两个节点之间一条 cubic-bezier 速度钟形完成完整变速（出发加速/中段达峰/接近减速，中间星降速过站，形状 Lab 可调，调试视图显示速度-时间曲线）；FOV 随速度呼吸（≤+6°）+ banking 压弯（≤5.5°）+ 星尘流速（≤2.2 倍）可开关；图案加大 S 弯与高低起伏（最大弦转角中位约 57° vs G15 约 25°，内角下限 112° 守无尖点）。正式默认仍 G7。',
  },
  {
    id: 'G18',
    label: 'G18 关键逻辑修复·星旋入场（实验）',
    pathPolicy: 'figure-eight-spiral-entry',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：修复 G17 五个关键逻辑问题——入场界面缺失（切 G18 回到入场构图+入场界面，点击开始飞第一颗星，不再直飞第二颗）；终点近停靠贴近最后一颗星且终局停留后拉起（真正抵达最后）；对数螺旋星旋图案（俯视星系旋臂，航向总转角默认种子 209°、24 种子中位 226° vs G17 摆幅 94°，内角≥108°守无尖点）；回程路线前视观察（视觉中心在路线前方，不以身后为轴心旋转）。贝塞尔变速/FOV/banking/星尘/八字回程/单主线保留。正式默认仍 G7。',
  },
  {
    id: 'G19',
    label: 'G19 空星空入场·首星渐入（实验）',
    pathPolicy: 'figure-eight-empty-sky-entry',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：开始是空星空（不展示完整星轨/七星全貌，只有背景星尘+入场文案/开始按钮）；点击开始相机真实向前 dolly-in 约 8.4s（cubic-bezier 变速、边飞边转、文案淡出、FOV 呼吸），第一颗星渐渐进入视野（远到近、暗到亮、小到大、光晕渐强），主线自首星逐段生长，抵达 01 停靠；后续星/线随旅程渐次显现、终局全显。星空后退底层提前实现（远/亮/中/近四层视差增益+速度驱动拖尾+wrap 回收，Lab 开关与强度滑杆，默认克制，正式飞行可复用）。G18 星旋图案/终点真抵达/终局停留/回程前视/贝塞尔变速/八字回程/单主线保留。正式默认仍 G7。',
  },
  {
    id: 'G20',
    label: 'G20 完成后直飞·入场前移（实验）',
    pathPolicy: 'figure-eight-direct-after-complete',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：完成后点击任意节点直接转到对应方向角度直飞过去停靠看星（不绕八字线）；前一个/后一个使用普通沿线飞行（八字/贝塞尔）；到最后一个节点不早展示完成/重来一遍，等终局完全拉起来停稳后再展示选项；节点介绍到节点后一直展示直到离开；入场明确向前穿梭（星尘向后退、首星迎面变大、视差方向修正）。空星空入场/单主线/八字回程第一遍/贝塞尔变速/速度感/星旋/终局拉起重走/调试多线保留。正式默认仍 G7。',
  },
  {
    id: 'G21',
    label: 'G21 单向前行·终局展示·进入登录（实验）',
    pathPolicy: 'forward-only-finale-login',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：降低工作量简化流程——只能一直向前逐星走，不能回上一个节点，无自由探索、无完成后直飞；最后拉起完整展示全图，鼠标经过（移动端点按）哪个节点展示哪个节点信息；终局有「进入登录」选项，登录前端完整流程（本地模拟、未接后端）后进入后续内容/游戏入口骨架。图案改为四方案设计探索（圆相一笔/北斗勺形/锦鲤双弧/旋涡星系臂，Lab 可切换对比，未定版）。空星空入场前移/单主线/贝塞尔变速/速度感/节点介绍常显/终局拉起保留。正式默认仍 G7。',
  },
  {
    id: 'G22',
    label: 'G22 随机不重复线路·行星节点（实验）',
    pathPolicy: 'forward-only-random-route-planets',
    forwardPolicy: 'look-field',
    controlSpacing: 0,
    note: '实验候选（非默认）：继承 G21 简化流程（只向前/终局 hover/进入登录）；每次打开/重开随机生成线路（9 家族+参数随机，指纹与几何差异避开最近 5 条，不重复）；七节点为多样行星（18 个预设档案随机抽 7 个不重复、与上次组合不同，程序化纹理气态条纹/冰/熔岩/海洋/沙漠/紫晶/带环/翡翠，介绍到达常显、终局悬停展示）。空星空入场前移/单主线/贝塞尔变速/终局拉起保留。正式默认仍 G7。',
  },
];
