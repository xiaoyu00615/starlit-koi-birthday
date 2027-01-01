import { Vector3 } from 'three';
import type { OrbitLeg } from '../../orbit/OrbitPlan';
import { type OrbitSampler } from '../../orbit/OrbitSampler';
import { createG10Track } from '../../orbit/G10Track';
import { createG11Track } from '../../orbit/G11Track';
import {
  type CandidateInput,
  type CameraPathCandidate,
  DEFAULT_TUNING,
  clamp01,
  clampRange,
  slerpDirection,
  routeArcLength,
  fingerprintPath,
  type TrackLike,
} from './shared';

/** createTrackCandidate 构造器（G22 模块化拆分自 CameraPathCandidates.ts，行为不变）。 */
export function createTrackCandidate(
  id: 'G10' | 'G11',
  input: CandidateInput,
  sampler: OrbitSampler,
  leg: OrbitLeg,
  startPosition: Vector3,
  arrival: ReturnType<OrbitSampler['arrivalFrame']>,
): CameraPathCandidate {
  const tuning = input.tuning ?? DEFAULT_TUNING;
  const closed = id === 'G11';
  const track: TrackLike = closed
    ? createG11Track(input.plan, tuning)
    : createG10Track(input.plan, tuning);
  const targetStation =
    track.stations.find((station) => station.id === leg.toId) ??
    track.stations[track.stations.length - 1]!;
  // G11 终点 = 轨道停靠点（双向同一停靠点，无 peel）；
  // G10 终点 = 产品抵达构图（正向站台 / 反向镜像停靠位）。
  const endPosition = closed
    ? targetStation.position.clone()
    : arrival
      ? arrival.position.clone()
      : sampler.sample(leg, 1).position.clone();
  const targetStar = targetStation.star.clone();
  const startForward =
    input.startForward?.clone().normalize() ??
    targetStar.clone().sub(startPosition).normalize();
  const endForward = input.endLookAt
    ? input.endLookAt.clone().sub(endPosition).normalize()
    : targetStar.clone().sub(endPosition).normalize();
  const velocity = input.startVelocity?.clone() ?? new Vector3();
  const speed0 = velocity.length();

  const projection = track.project(startPosition);
  const startStation = track.stations.find(
    (station) => station.position.distanceTo(startPosition) < 0.02,
  );
  const s0 = startStation ? startStation.s : projection.s;
  const distToTrack = startStation ? 0 : projection.distance;
  const tangent0 = track.tangentAt(s0, new Vector3());
  const vAlong = velocity.dot(tangent0);

  // 方向规则：G10 按开放链弧长顺序；G11 闭环走较短弧
  // （targetS 为展开坐标，可超出 [0, L)，pointAt 内部折回）。
  let direction: 1 | -1;
  let targetS: number;
  if (closed) {
    const delta = track.shortestDelta!(s0, targetStation.s);
    direction = delta >= 0 ? 1 : -1;
    targetS = s0 + delta;
  } else if (Math.abs(targetStation.s - s0) > 0.05) {
    direction = targetStation.s > s0 ? 1 : -1;
    targetS = targetStation.s;
  } else {
    direction = endPosition.distanceTo(targetStation.position) < 0.02 ? 1 : -1;
    targetS = targetStation.s;
  }
  const initialArcDistance = Math.abs(targetS - s0);

  // 进站并线起点：终点就是站台（正向抵达 / G11 停靠点）时不并线；否则提前 peel。
  const endIsStation = endPosition.distanceTo(targetStation.position) < 0.02;
  const peelLength = endIsStation
    ? 0
    : clampRange(endPosition.distanceTo(targetStation.position) * 0.95, 8, 16);
  let peelStartS = closed
    ? targetS
    : clampRange(targetStation.s - direction * peelLength, 0, track.totalLength);

  type RouteSample = { point: Vector3; sourceS: number | null };
  const samples: RouteSample[] = [];
  const pushSample = (point: Vector3, sourceS: number | null) => {
    const last = samples[samples.length - 1];
    if (last && last.point.distanceToSquared(point) < 1e-12) return;
    samples.push({ point: point.clone(), sourceS });
  };
  const pushTrackPiece = (fromS: number, toS: number) => {
    const span = Math.abs(toS - fromS);
    const steps = Math.max(1, Math.ceil(span / 0.25));
    for (let index = 0; index <= steps; index += 1) {
      const s = fromS + ((toS - fromS) * index) / steps;
      pushSample(track.pointAt(s, new Vector3()), s);
    }
  };
  const pushQuinticPiece = (p0: Vector3, p1: Vector3, m0: Vector3, m1: Vector3) => {
    const chord = p0.distanceTo(p1);
    const steps = Math.max(8, Math.ceil(chord / 0.25));
    for (let index = 0; index <= steps; index += 1) {
      const u = index / steps;
      const u2 = u * u;
      const u3 = u2 * u;
      const u4 = u3 * u;
      const u5 = u4 * u;
      const point = p0
        .clone()
        .multiplyScalar(1 - 10 * u3 + 15 * u4 - 6 * u5)
        .addScaledVector(m0, u - 6 * u3 + 8 * u4 - 3 * u5)
        .addScaledVector(p1, 10 * u3 - 15 * u4 + 6 * u5)
        .addScaledVector(m1, -4 * u3 + 7 * u4 - 3 * u5);
      pushSample(point, null);
    }
  };

  let turnaround = false;
  let turnaroundArc = -1;
  let initialSpeed = 0;
  let mainStartS = s0;

  const brakeDistance = (vAlong * vAlong) / (2 * (closed ? 7.5 : 5.5));
  const needsOvershoot =
    distToTrack < 0.6 &&
    speed0 > 0.8 &&
    Math.abs(vAlong) > 0.8 &&
    (vAlong * direction < 0 ||
      // G11 同向但刹不住：先过冲停靠点减速停车，再沿轨走回（不绕整圈）。
      (closed && brakeDistance > initialArcDistance + 2));
  if (needsOvershoot) {
    // 反向改道：先沿当前方向减速过冲到停车点，再沿轨返回。
    const sTurn = closed
      ? s0 + Math.sign(vAlong) * brakeDistance
      : clampRange(s0 + Math.sign(vAlong) * brakeDistance, 0, track.totalLength);
    if (Math.abs(sTurn - s0) > 0.8) {
      turnaround = true;
      initialSpeed = Math.abs(vAlong);
      pushTrackPiece(s0, sTurn);
      turnaroundArc = routeArcLength(samples);
      mainStartS = sTurn;
      if (closed) {
        // 停车后速度为零，方向可自由选：从停车点走较短弧到停靠点。
        const delta = track.shortestDelta!(sTurn, targetStation.s);
        direction = delta >= 0 ? 1 : -1;
        targetS = sTurn + delta;
        peelStartS = targetS;
      }
    }
  }

  if (!turnaround && distToTrack > 0.05) {
    // 并线：从当前位姿（全景 / 镜像停靠位 / 轨道外）平滑汇入轨道。
    const mergeLength = clampRange(distToTrack * 1.4, 7, 20);
    let sJoin: number;
    if (closed) {
      // 并线点不越过目标停靠点（短弧时直接汇入停靠点）。
      sJoin = s0 + direction * Math.min(mergeLength, initialArcDistance);
    } else {
      sJoin = clampRange(s0 + direction * mergeLength, 0, track.totalLength);
      // 并线点不越过进站并线起点（短路线时直接汇入进站段）。
      if (direction > 0) sJoin = Math.min(sJoin, Math.max(s0, peelStartS));
      else sJoin = Math.max(sJoin, Math.min(s0, peelStartS));
    }
    const joinPoint = track.pointAt(sJoin, new Vector3());
    const chord = startPosition.distanceTo(joinPoint);
    const departDirection =
      speed0 > 0.8 ? velocity.clone().divideScalar(speed0) : startForward.clone();
    pushQuinticPiece(
      startPosition,
      joinPoint,
      departDirection.multiplyScalar(chord * 0.85),
      track.tangentAt(sJoin, new Vector3()).multiplyScalar(direction * chord * 0.85),
    );
    mainStartS = sJoin;
    if (speed0 > 0.8) {
      const mergeTangent = samples.length > 1
        ? samples[1]!.point.clone().sub(samples[0]!.point).normalize()
        : startForward;
      initialSpeed = clampRange(velocity.dot(mergeTangent), 0, speed0);
    }
  } else if (!turnaround) {
    initialSpeed = speed0 > 0.8 ? clampRange(vAlong * direction, 0, speed0) : 0;
  }

  // 主轨段：沿轨道顺序经过中间站台，不抄近道。
  if (!closed) {
    if (direction > 0) peelStartS = Math.max(peelStartS, Math.min(mainStartS, targetStation.s));
    else peelStartS = Math.min(peelStartS, Math.max(mainStartS, targetStation.s));
  }
  pushTrackPiece(mainStartS, peelStartS);
  // 退化路线（已在目标停靠点）：保证采样表至少两点，后续重采样不越界。
  if (samples.length < 2) pushSample(endPosition, targetS);

  if (!endIsStation) {
    const peelPoint = track.pointAt(peelStartS, new Vector3());
    const chord = peelPoint.distanceTo(endPosition);
    pushQuinticPiece(
      peelPoint,
      endPosition,
      track.tangentAt(peelStartS, new Vector3()).multiplyScalar(direction * chord * 0.85),
      endForward.clone().multiplyScalar(chord * 0.85),
    );
  }
  // 端点严格精确（采样表首尾钉死）。
  samples[0] = { point: startPosition.clone(), sourceS: samples[0]?.sourceS ?? null };
  samples[samples.length - 1] = {
    point: endPosition.clone(),
    sourceS: samples[samples.length - 1]?.sourceS ?? null,
  };

  const intermediateIds = closed
    ? track.stations
        .filter((station) => station.id !== targetStation.id)
        .filter((station) => !startStation || station.id !== startStation.id)
        .map((station) => ({
          id: station.id,
          rep: mainStartS + track.shortestDelta!(mainStartS, station.s),
        }))
        .filter(({ rep }) =>
          direction > 0
            ? rep > mainStartS + 0.05 && rep < targetS - 0.05
            : rep < mainStartS - 0.05 && rep > targetS + 0.05,
        )
        .sort((a, b) => (direction > 0 ? a.rep - b.rep : b.rep - a.rep))
        .map((station) => station.id)
    : track.stations
        .filter((station) => {
          if (station.id === targetStation.id) return false;
          if (startStation && station.id === startStation.id) return false;
          const low = Math.min(mainStartS, targetStation.s, s0);
          const high = Math.max(mainStartS, targetStation.s, s0);
          return station.s > low + 0.05 && station.s < high - 0.05;
        })
        .sort((a, b) => (direction > 0 ? a.s - b.s : b.s - a.s))
        .map((station) => station.id);

  // —— 等弧长重采样（ds=0.25）——
  const rawCumulative: number[] = [0];
  for (let index = 1; index < samples.length; index += 1) {
    rawCumulative.push(
      rawCumulative[index - 1]! + samples[index]!.point.distanceTo(samples[index - 1]!.point),
    );
  }
  const routeLength = Math.max(0.5, rawCumulative[rawCumulative.length - 1]!);
  const DS = 0.25;
  const count = Math.max(8, Math.round(routeLength / DS));
  const points: Vector3[] = [];
  const sourceSList: (number | null)[] = [];
  {
    let cursor = 0;
    for (let index = 0; index <= count; index += 1) {
      const target = (index / count) * routeLength;
      while (cursor < rawCumulative.length - 2 && rawCumulative[cursor + 1]! < target) {
        cursor += 1;
      }
      const span = rawCumulative[cursor + 1]! - rawCumulative[cursor]!;
      const local = span > 1e-12 ? (target - rawCumulative[cursor]!) / span : 0;
      points.push(samples[cursor]!.point.clone().lerp(samples[cursor + 1]!.point, local));
      const a = samples[cursor]!.sourceS;
      const b = samples[cursor + 1]!.sourceS;
      sourceSList.push(a !== null && b !== null ? a + (b - a) * local : null);
    }
  }
  points[0] = startPosition.clone();
  points[count] = endPosition.clone();
  const ds = routeLength / count;
  const tangents: Vector3[] = points.map((_, index) => {
    const low = points[Math.max(0, index - 2)]!;
    const high = points[Math.min(count, index + 2)]!;
    const tangent = high.clone().sub(low);
    return tangent.lengthSq() < 1e-18 ? startForward.clone() : tangent.normalize();
  });
  const curvature = new Float64Array(count + 1);
  for (let index = 0; index <= count; index += 1) {
    const low = Math.max(0, index - 4);
    const high = Math.min(count, index + 4);
    curvature[index] = tangents[low]!.angleTo(tangents[high]!) / Math.max(1e-9, (high - low) * ds);
  }

  // —— 变速剖面（先于方向场）：沿弧长曲率限速 + 加速度受限扫掠 ——
  // v ≤ min(cruise, √(aLat/κ), ωTangent/κ)：弯道减速、直道加速；
  // 方向场的转头速率随后按时间域预算整体拉伸时长，不靠原地等待。
  const cruiseSpeed = clampRange(16 + routeLength * 0.05, 16.5, 22);
  const maxAccel = 10;
  const speedLimit = new Float64Array(count + 1);
  for (let index = 0; index <= count; index += 1) {
    const kappa = Math.max(curvature[index]!, 1e-4);
    speedLimit[index] = Math.max(
      3.0,
      Math.min(cruiseSpeed, Math.sqrt(30 / kappa), 1.6 / kappa),
    );
  }
  for (let pass = 0; pass < 2; pass += 1) {
    const source = Float64Array.from(speedLimit);
    for (let index = 0; index <= count; index += 1) {
      let sum = 0;
      let weightSum = 0;
      for (let offset = -8; offset <= 8; offset += 1) {
        const at = Math.min(count, Math.max(0, index + offset));
        const weight = 1 - Math.abs(offset) / 9;
        sum += source[at]! * weight;
        weightSum += weight;
      }
      speedLimit[index] = sum / weightSum;
    }
  }
  const speeds = Float64Array.from(speedLimit);
  const turnaroundIndex =
    turnaround && turnaroundArc > 0 ? Math.round(turnaroundArc / ds) : -1;
  speeds[count] = 0;
  for (let index = count - 1; index >= 0; index -= 1) {
    speeds[index] = Math.min(speeds[index]!, Math.sqrt(speeds[index + 1]! ** 2 + 2 * maxAccel * ds));
  }
  if (turnaroundIndex > 0 && turnaroundIndex < count) {
    speeds[turnaroundIndex] = 0;
    for (let index = turnaroundIndex - 1; index >= 0; index -= 1) {
      speeds[index] = Math.min(
        speeds[index]!,
        Math.sqrt(speeds[index + 1]! ** 2 + 2 * maxAccel * ds),
      );
    }
  }
  speeds[0] = initialSpeed;
  for (let index = 1; index <= count; index += 1) {
    const accelCap = Math.sqrt(speeds[index - 1]! ** 2 + 2 * maxAccel * ds);
    const brakeFloor = Math.sqrt(Math.max(0, speeds[index - 1]! ** 2 - 2 * maxAccel * ds));
    speeds[index] = Math.max(Math.min(speeds[index]!, accelCap), Math.min(brakeFloor, accelCap));
    if (index === turnaroundIndex) speeds[index] = 0;
  }
  speeds[count] = 0;
  const times = new Float64Array(count + 1);
  for (let index = 1; index <= count; index += 1) {
    const meanSpeed = Math.max(0.3, (speeds[index - 1]! + speeds[index]!) / 2);
    times[index] = times[index - 1]! + ds / meanSpeed;
  }
  const profileDuration = Math.max(0.5, times[count]!);

  // —— 观察方向场：前视弦为基 + 时间域端点修正（余弦窗）——
  // 基方向看向轨道前方一点（pure-pursuit 前视弦，边飞边转）；
  // 出发/抵达朝向与基方向的差用四元数修正按时间分数 τ 的余弦窗
  // 分布到全程（与 G9 同族：角速度余弦调制、端点导数为零）。
  // 反向出发时基方向与当前朝向近反向——修正轴取世界 up 的垂直分量
  // （绕竖直轴回头），避免近反向 slerp 轴不稳定造成的拧头尖峰。
  const lookahead = clampRange(routeLength * 0.2, 7, 13);
  const baseField: Vector3[] = [];
  for (let index = 0; index <= count; index += 1) {
    const s = index * ds;
    const aheadIndex = Math.min(count, Math.round((s + lookahead) / ds));
    const toAhead = points[aheadIndex]!.clone().sub(points[index]!);
    baseField.push(
      toAhead.lengthSq() > 1e-9 ? toAhead.normalize() : tangents[index]!.clone(),
    );
  }
  // 限速跟踪（头部式）：方向场从当前真实朝向出发，以受限角速度
  // 追踪基方向（轨道前方），出发/抵达两端角速度上限余弦渐入渐出。
  // 直接把端点修正四元数叠到旋转的基方向上会让方向走出额外一圈
  // （实测相邻反向总转角 317°，直达只需 135°）；跟踪式只转必要的角，
  // 弯道里视角自然切内圈平滑，不拧头、不突然调视角。
  // 时长迭代：剖面时长装不下必要转角时（短航段反向要回头 135°），
  // 先把时间轴等比拉长再积分方向场——长在滑行上，而不是末端跳变补转。
  let timeScale = 1;
  let field: Vector3[] = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const scaledDuration = profileDuration * timeScale;
    field = [startForward.clone()];
    let current = startForward.clone();
    // 二阶跟踪状态：角速度向量（轴×速率），变化率受限——
    // 角加速度从构造上有界，不靠事后拉伸时长压尖峰。
    let omegaVector = new Vector3();
    for (let index = 1; index <= count; index += 1) {
      const scaledTime = times[index]! * timeScale;
      const tau = times[index]! / profileDuration;
      const dt = Math.max(1e-9, (times[index]! - times[index - 1]!) * timeScale);
      // 目标：基方向，末段渐进吸引到抵达构图朝向。
      // G11 停靠朝向与轨道切向近垂直（看向环内星辰），吸引须更早开始，
      // 否则末段要把视角从轨道前方大角度拧回环内（峰值角速度来源）。
      const endWeightStart = closed ? 0.2 : 0.35;
      const endWeightSpan = closed ? 0.6 : 0.5;
      const endWeight =
        tau <= endWeightStart
          ? 0
          : tau >= endWeightStart + endWeightSpan
            ? 1
            : 0.5 * (1 - Math.cos((Math.PI * (tau - endWeightStart)) / endWeightSpan));
      // 目标 = 直达转头（G9 余弦调制 slerp）与轨道前视的混合：
      // 纯跟轨道切向会把每段弯道的总转角全转一遍（实测 280°），
      // 混合后视角仍偏向轨道前方、弯道切内圈，总转角接近直达量级。
      const directU =
        tau -
        (0.52 / (2 * Math.PI)) * Math.sin(2 * Math.PI * tau) -
        (0.16 / (4 * Math.PI)) * Math.sin(4 * Math.PI * tau);
      const direct = slerpDirection(startForward, endForward, directU);
      // G11 基方向权重更低：停靠朝向看向环内，轨道前视只作偏向参考，
      // 权重过高会让视角先转到轨道方向再转回星辰，多转一圈冤枉角。
      const blendedGoal = slerpDirection(direct, baseField[index]!, closed ? (turnaround ? 0.1 : 0.25) : 0.5);
      const goal =
        endWeight > 0
          ? slerpDirection(blendedGoal, endForward, endWeight)
          : blendedGoal;
      const rampIn = Math.min(1, scaledTime / 2.8);
      const rampOut = Math.min(1, Math.max(0, (scaledDuration - scaledTime) / 1.6));
      let omegaMax = (closed ? 0.84 : 0.95) * Math.sin((Math.PI / 2) * Math.min(rampIn, Math.max(rampOut, 0.45)));
      // 截止感知：剩余转角必须能在剩余时间内转完，否则末端钉死会跳变。
      const remaining = Math.max(0.15, scaledDuration - scaledTime);
      if (tau > 0.45) {
        const required = (current.angleTo(endForward) / remaining) * 1.7;
        omegaMax = Math.max(omegaMax, Math.min(required, 1.2));
      }
      const angle = current.angleTo(goal);
      const axis = new Vector3().crossVectors(current, goal);
      const desiredOmega =
        angle > 1e-9 && axis.lengthSq() > 1e-14
          ? axis.normalize().multiplyScalar(Math.min(omegaMax, 2.0 * angle))
          : new Vector3();
      const alphaMax = 1.1 * (0.35 + 0.65 * Math.min(1, scaledTime / 1.5));
      const deltaOmega = desiredOmega.clone().sub(omegaVector);
      const deltaLength = deltaOmega.length();
      const maxDelta = alphaMax * dt;
      if (deltaLength > maxDelta && deltaLength > 1e-12) {
        deltaOmega.multiplyScalar(maxDelta / deltaLength);
      }
      omegaVector = omegaVector.clone().add(deltaOmega);
      const rate = omegaVector.length();
      if (rate > 1e-9) {
        current = current
          .clone()
          .applyAxisAngle(omegaVector.clone().divideScalar(rate), rate * dt)
          .normalize();
      }
      field.push(current.clone());
    }
    const residual = field[count]!.angleTo(endForward);
    if (residual < (closed && turnaround ? 0.22 : 0.1) || timeScale > 3.2) break;
    timeScale *= 1 + Math.min(0.8, residual * 0.55);
  }
  if (timeScale !== 1) {
    for (let index = 0; index <= count; index += 1) {
      times[index]! *= timeScale;
      speeds[index]! /= timeScale;
    }
  }
  const fieldDuration = profileDuration * timeScale;
  field[0] = startForward.clone();
  // 末端残差分布修正：把跟踪剩余的小角度摊到最后 20% 时间里转完，
  // 端点精确且不跳变（直接钉死会在最后一格形成角加速度尖峰）。
  {
    const residualAngle = field[count]!.angleTo(endForward);
    const residualAxis = new Vector3().crossVectors(field[count]!, endForward);
    if (residualAngle > 1e-9 && residualAxis.lengthSq() > 1e-14) {
      residualAxis.normalize();
      for (let index = 0; index <= count; index += 1) {
        const tau = times[index]! / fieldDuration;
        if (tau <= 0.8) continue;
        const local = Math.min(1, (tau - 0.8) / 0.2);
        const weight = local * local * (3 - 2 * local);
        field[index] = field[index]!
          .clone()
          .applyAxisAngle(residualAxis, residualAngle * weight)
          .normalize();
      }
    }
  }
  field[count] = endForward.clone();

  // 滚转对齐绕行（与 G9 同手法）：方向场只给前方向，滚转由求解器
  // 平行传输；若传输到终点的 up 与抵达构图 up 差很多，outro 融合
  // 会在中途把滚转差一次补回来（实测角速度饱和的来源）。给方向场
  // 加 sin² 包络的小绕行（端点值与导数皆零），搜索使滚转差最小的绕行量。
  {
    const worldUp = new Vector3(0, 1, 0);
    const projectedUp = (direction: Vector3): Vector3 => {
      const projected = worldUp.clone().addScaledVector(direction, -worldUp.dot(direction));
      return projected.lengthSq() < 1e-9 ? new Vector3(0, 0, 1) : projected.normalize();
    };
    const detourAxisA = new Vector3().crossVectors(startForward, endForward);
    if (detourAxisA.lengthSq() < 1e-9) detourAxisA.crossVectors(startForward, worldUp);
    if (detourAxisA.lengthSq() < 1e-9) detourAxisA.set(1, 0, 0);
    detourAxisA.normalize();
    const midDirection = field[Math.floor(count / 2)]!.clone();
    const detourAxisB = new Vector3().crossVectors(detourAxisA, midDirection).normalize();
    const desiredEndUp = projectedUp(endForward);
    const applyDetour = (a: number, b: number): Vector3[] =>
      field.map((direction, index) => {
        const tau = times[index]! / fieldDuration;
        const envelope = Math.sin(Math.PI * Math.min(1, Math.max(0, tau))) ** 2;
        if (envelope < 1e-6 || (a === 0 && b === 0)) return direction.clone();
        return direction
          .clone()
          .addScaledVector(detourAxisA, a * envelope)
          .addScaledVector(detourAxisB, b * envelope)
          .normalize();
      });
    let best = { a: 0, b: 0, score: Number.POSITIVE_INFINITY };
    for (let a = -0.64; a <= 0.6401; a += 0.16) {
      for (let b = -0.64; b <= 0.6401; b += 0.16) {
        const candidateField = applyDetour(a, b);
        const transportedUp = projectedUp(startForward);
        let previous = candidateField[0]!.clone();
        let turn = 0;
        const step = Math.max(1, Math.floor(count / 128));
        for (let index = step; index <= count; index += step) {
          const direction = candidateField[index]!;
          turn += direction.angleTo(previous);
          const axis = new Vector3().crossVectors(previous, direction);
          const angle = previous.angleTo(direction);
          if (axis.lengthSq() > 1e-14 && angle > 1e-9) {
            transportedUp.applyAxisAngle(axis.normalize(), angle);
          }
          transportedUp.addScaledVector(direction, -transportedUp.dot(direction));
          if (transportedUp.lengthSq() > 1e-12) transportedUp.normalize();
          previous = direction.clone();
        }
        const rollMismatch = transportedUp.angleTo(desiredEndUp);
        const score = rollMismatch * 2.6 + turn * 0.35 + (a * a + b * b) * 0.35;
        if (score < best.score) best = { a, b, score };
      }
    }
    if (best.a !== 0 || best.b !== 0) {
      const detoured = applyDetour(best.a, best.b);
      for (let index = 0; index <= count; index += 1) field[index] = detoured[index]!;
      field[0] = startForward.clone();
      field[count] = endForward.clone();
    }
  }

  // 角速度/角加速度预算：方向场实测峰值超限就整体等比放慢
  // （剖面形状不变、长在滑行上），与 G9 的时长预算同口径。
  let peakOmega = 0;
  let peakAlpha = 0;
  {
    // 均匀 τ 网格量测（与 G9 同口径）：弧长采样在低速段 dt 极小，
    // 逐采样差分会把采样抖动放大成假的角加速度尖峰。
    const grid = 256;
    const fieldAtTau = (tau: number): Vector3 => {
      const target = tau * fieldDuration;
      let low = 0;
      let high = count;
      while (low < high - 1) {
        const mid = (low + high) >> 1;
        if (times[mid]! < target) low = mid;
        else high = mid;
      }
      const span = Math.max(1e-9, times[high]! - times[low]!);
      return slerpDirection(field[low]!, field[high]!, (target - times[low]!) / span);
    };
    let previous = fieldAtTau(0);
    let previousOmega = 0;
    for (let index = 1; index <= grid; index += 1) {
      const current = fieldAtTau(index / grid);
      const dt = fieldDuration / grid;
      const omega = current.angleTo(previous) / dt;
      peakOmega = Math.max(peakOmega, omega);
      if (index > 1) peakAlpha = Math.max(peakAlpha, Math.abs(omega - previousOmega) / dt);
      previousOmega = omega;
      previous = current;
    }
  }
  const stretch = clampRange(
    Math.max(peakOmega / (closed ? 0.82 : 1.0), Math.sqrt(peakAlpha / (closed ? 1.15 : 1.3))),
    1,
    2.4,
  );
  const duration = fieldDuration * stretch;
  for (let index = 0; index <= count; index += 1) {
    times[index]! *= stretch;
    speeds[index]! /= stretch;
  }
  // 时长被转角拉长时把时间表向匀速压平（与 G9 同手法）：均速不变，
  // 但出发/抵达两端不再长时间低于 1u/s——长在持续滑行上，不靠等待。
  const totalScale = duration / Math.max(1e-9, profileDuration);
  const flatten = Math.min(0.65, Math.max(0, (totalScale - 1) * 0.6));
  if (flatten > 0) {
    for (let index = 0; index <= count; index += 1) {
      times[index] = times[index]! * (1 - flatten) + (index / count) * duration * flatten;
    }
  }
  const positions: number[] = [];
  const timeFractions: number[] = [];
  for (let index = 0; index <= count; index += 1) {
    positions.push(index / count);
    timeFractions.push(times[index]! / duration);
  }
  if (positions[positions.length - 1] !== 1) {
    positions.push(1);
    timeFractions.push(1);
  }
  const peakSpeed = Math.max(...speeds);

  // —— 偏离量测：主轨段应 ≈0（中心线），并线/进站段如实报告 ——
  let mainTrackDeviation = 0;
  let maxTrackDeviation = 0;
  for (let index = 0; index <= count; index += 2) {
    const deviation = track.project(points[index]!).distance;
    maxTrackDeviation = Math.max(maxTrackDeviation, deviation);
    if (sourceSList[index] !== null) {
      mainTrackDeviation = Math.max(mainTrackDeviation, deviation);
    }
  }

  const positionAtQ = (q: number, out = new Vector3()): Vector3 => {
    const scaled = clamp01(q) * count;
    const index = Math.min(count - 1, Math.floor(scaled));
    const u = scaled - index;
    const u2 = u * u;
    const u3 = u2 * u;
    return out
      .copy(points[index]!)
      .multiplyScalar(2 * u3 - 3 * u2 + 1)
      .addScaledVector(tangents[index]!, (u3 - 2 * u2 + u) * ds)
      .addScaledVector(points[index + 1]!, -2 * u3 + 3 * u2)
      .addScaledVector(tangents[index + 1]!, (u3 - u2) * ds);
  };
  const forwardAt = (q: number, out = new Vector3()): Vector3 => {
    const scaled = clamp01(q) * count;
    const index = Math.min(count - 1, Math.floor(scaled));
    return out.copy(slerpDirection(field[index]!, field[index + 1]!, scaled - index));
  };

  let railDeviation = 0;
  const scratch = new Vector3();
  for (let index = 0; index <= 256; index += 1) {
    const q = index / 256;
    positionAtQ(q, scratch);
    railDeviation = Math.max(railDeviation, scratch.distanceTo(sampler.sample(leg, q).rail));
  }

  return {
    meta: closed
      ? {
          id: 'G11',
          label: 'G11 少弯折轨道（实验）',
          pathPolicy: 'outer-loop-track',
          forwardPolicy: 'look-field',
          controlSpacing: 0,
          note: '实验候选（非默认）：大外圈缓弯闭环包络七星，停靠点双向一致，沿较短弧行进、返回沿线走回。',
        }
      : {
          id: 'G10',
          label: 'G10 轨道过山车（实验）',
          pathPolicy: 'global-track-roller-coaster',
          forwardPolicy: 'look-field',
          controlSpacing: 0,
          note: '实验候选（非默认）：平滑外圈轨道常显，沿轨经过中间站、返回沿线走回，弯道减速直道加速。',
        },
    arcLength: routeLength,
    maxRailDeviation: railDeviation,
    endpoints: {
      startPosition: startPosition.clone(),
      endPosition: endPosition.clone(),
      startSource: 'caller',
      startTangent: tangents[0]!.clone(),
      endTangent: tangents[count]!.clone(),
      orientationSource: 'controller-fusion',
    },
    curveFingerprint: fingerprintPath(positionAtQ),
    positionAt: (q, out = new Vector3()) => {
      if (q <= 0) return out.copy(startPosition);
      if (q >= 1) return out.copy(endPosition);
      return positionAtQ(q, out);
    },
    forwardAt,
    railAt: (q, out = new Vector3()) => out.copy(sampler.sample(leg, clamp01(q)).rail),
    suggestedDuration: duration,
    speedShapingGain: 0,
    timeTable: { positions, times: timeFractions },
    fusionWindows: { introEnd: 0.08, outroStart: 0.5 },
    peakSpeed,
    trackRoute: {
      intermediateIds,
      mainTrackDeviation,
      maxTrackDeviation,
      seatOffset: Math.hypot(track.seatHeight, track.railHalfGauge),
      direction,
      turnaround,
      trackLength: track.totalLength,
      closedLoop: closed,
      dockDistance: targetStation.dockDistance,
      arcDistance: initialArcDistance,
    },
    arrivalOverride: closed
      ? {
          position: endPosition.clone(),
          travelDirection: track
            .tangentAt(targetS, new Vector3())
            .multiplyScalar(direction)
            .normalize(),
        }
      : undefined,
  } satisfies CameraPathCandidate;
}

