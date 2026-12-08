import { describe, expect, it } from 'vitest';

import {
  CAMERA_TUNING,
  CAMERA_TUNING_BOUNDS,
  readTuningNumber,
  withTuningNumber,
} from './CameraConfig';
import {
  changedKeys,
  parseLabTuning,
  reloadRequiredKeys,
  resetLabTuning,
  serializeLabTuning,
} from './CameraLab';

/**
 * Camera Lab 的参数管理：安全导入是这个工作台唯一能把生产参数改坏的入口。
 *
 * 断言的重点不是「能不能导入」，而是**导入坏了会怎样**：
 * 超出范围要拒、类型不对要拒、字段拼错要拒，而且拒了要说得清原因。
 * 一条都不能是「静默忽略」——静默忽略会让用户以为调参生效了。
 */

describe('序列化：导出的就是可调参数表', () => {
  it('导出全部可调字段，且与默认值一致', () => {
    const text = serializeLabTuning();
    const parsed = JSON.parse(text) as Record<string, number>;

    expect(Object.keys(parsed).sort()).toEqual(CAMERA_TUNING_BOUNDS.map((b) => b.key).sort());

    for (const bound of CAMERA_TUNING_BOUNDS) {
      expect(parsed[bound.key], bound.key).toBeCloseTo(readTuningNumber(CAMERA_TUNING, bound.key), 9);
    }
  });

  it('导出的文本能被自己导入回来（往返无损）', () => {
    const custom = withTuningNumber(CAMERA_TUNING, 'lookAhead.base', 9.5);
    const result = parseLabTuning(serializeLabTuning(custom));

    expect(result.rejected).toHaveLength(0);
    expect(readTuningNumber(result.tuning, 'lookAhead.base')).toBeCloseTo(9.5, 9);
  });
});

describe('安全导入：能收的收、该拒的拒', () => {
  it('合法字段被接受', () => {
    const result = parseLabTuning('{"fov": 62, "orientation.damping": 9.5}');

    expect(result.rejected).toHaveLength(0);
    expect(result.applied.sort()).toEqual(['fov', 'orientation.damping']);
    expect(result.tuning.fov).toBe(62);
    expect(result.tuning.orientation.damping).toBeCloseTo(9.5, 9);
  });

  it('超出范围的字段被拒绝，且保留基准值', () => {
    const result = parseLabTuning('{"fov": 200, "lookAhead.base": 3}');

    expect(result.applied).toEqual(['lookAhead.base']);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]?.field).toBe('fov');
    expect(result.rejected[0]?.reason).toContain('35');
    // 拒绝的字段不能顺手写进去。
    expect(result.tuning.fov).toBe(CAMERA_TUNING.fov);
    expect(readTuningNumber(result.tuning, 'lookAhead.base')).toBe(3);
  });

  it.each([
    ['NaN', '{"fov": NaN}'],
    ['字符串', '{"fov": "55"}'],
    ['null', '{"fov": null}'],
    ['布尔', '{"fov": true}'],
  ])('非有限数一律拒绝：%s', (_label, text) => {
    // 注意 NaN 在 JSON 里不合法，这里用宽松解析器会抛——两条分支都得拒。
    const result = parseLabTuning(text);

    expect(result.applied).toHaveLength(0);
    expect(result.rejected.length).toBeGreaterThan(0);
  });

  it('未知字段被拒绝并说明原因（拼错的键不能静默忽略）', () => {
    const result = parseLabTuning('{"lookAhead.bass": 7}');

    expect(result.applied).toHaveLength(0);
    expect(result.rejected[0]?.field).toBe('lookAhead.bass');
    expect(result.rejected[0]?.reason).toContain('未知字段');
  });

  it('顶层不是对象时整份拒绝', () => {
    for (const text of ['[]', '42', 'null', '"x"']) {
      const result = parseLabTuning(text);
      expect(result.applied, text).toHaveLength(0);
      expect(result.rejected.length, text).toBeGreaterThan(0);
    }
  });

  it('JSON 崩了要给得出原因，而不是抛异常', () => {
    const result = parseLabTuning('{ fov: 55, }');

    expect(result.applied).toHaveLength(0);
    expect(result.rejected[0]?.field).toBe('JSON');
  });
});

describe('变更清单', () => {
  it('默认值下没有任何改动', () => {
    expect(changedKeys(resetLabTuning())).toHaveLength(0);
    expect(reloadRequiredKeys(resetLabTuning())).toHaveLength(0);
  });

  it('区分「当帧生效」与「需要重新生成计划才生效」', () => {
    // B02 之后**只有纯渲染参数**当帧生效（fov）。前视 / 伴轨 / 限速全部
    // 归「下一段生效」：它们决定几何、朝向与时长预算，飞行中变就是 B-03。
    const render = withTuningNumber(CAMERA_TUNING, 'fov', 60);
    const look = withTuningNumber(CAMERA_TUNING, 'lookAhead.base', 12);
    const geometry = withTuningNumber(CAMERA_TUNING, 'arrivalDistance', 9);

    expect(changedKeys(render)).toEqual(['fov']);
    expect(reloadRequiredKeys(render)).toHaveLength(0);

    expect(changedKeys(look)).toEqual(['lookAhead.base']);
    expect(reloadRequiredKeys(look)).toEqual(['lookAhead.base']);

    expect(changedKeys(geometry)).toEqual(['arrivalDistance']);
    expect(reloadRequiredKeys(geometry)).toEqual(['arrivalDistance']);
  });
});
