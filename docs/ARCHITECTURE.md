# 架构说明

## 分层

```
┌──────────────────────── apps/web（浏览器）────────────────────────┐
│ net.ts      WebSocket 客户端、遥测缓冲（40 ms 延迟插值）、历史采样   │
│ scene/      World（渲染器 / 泛光 / 浮动原点 / 相机）                  │
│             EarthSystem（数字地球 / 大气 / 天空 / 星空 / 太阳）        │
│             RocketModel · SatelliteModel · LaunchSite                 │
│ ui/         panels（分层菜单）· hud（遥测卡 / 姿态仪）· map · chart   │
└──────────────▲──────────────────────────────┬─────────────────────┘
               │ tm 30 Hz / paths 1 Hz         │ configure / control / command
┌──────────────┴──────────── apps/server ──────▼─────────────────────┐
│ index.ts    HTTP：/api/health /api/catalog /api/plan               │
│             /api/sessions/:id/telemetry.csv；静态托管前端构建       │
│ session.ts  每个连接一个 MissionSim；33 ms 节拍、22 ms CPU 预算、    │
│             分阶段倍速上限；遥测精简；历史记录                      │
│ planner.ts  worker_threads 运行上升段规划，不阻塞仿真节拍           │
└──────────────▲─────────────────────────────────────────────────────┘
               │ import
┌──────────────┴──────────── packages/core ──────────────────────────┐
│ env/        坐标系、引力、大气、星历、地磁                          │
│ orbit/      轨道根数互换、J2 长期项、太阳同步倾角                   │
│ vehicle/    运载器构型与推进、闭环制导、卫星质量特性与面元          │
│ attitude/   参考姿态、控制律、执行机构分配、扰动力矩、MEKF          │
│ sim/        MissionSim（阶段机 + 耦合积分）、预设、遥测类型          │
└────────────────────────────────────────────────────────────────────┘
```

## 积分与步长

- 上升段：RK4，0.02 s（末段制导 0.01 s）。
- 在轨：平动与转动耦合 RK4，步长随时间加速自适应；点火期间限速 50×。
- 姿态确定：每步先在时刻 t 做 MEKF 量测更新，再计算控制，最后传播到 t+dt。

## 消息协议（WebSocket /ws）

客户端 → 服务端

| type | 内容 |
| --- | --- |
| `configure` | `launcherId` / `satelliteIndex` / `targetId` / `target` / `siteId` / `launchEpochMs` / `env` / `countdown` / `seed`（仅发射前） |
| `control` | `launch` / `pause` / `resume` / `reset` / `warp`（value） |
| `command` | `adcs`、`maneuver`、`cancelManeuver`、`env`、`disturb`、`deploy`、`scrub` |

服务端 → 客户端：`hello`、`reset`、`plan`、`planning`、`clock`、`error`、`tm`（遥测 + 新事件）、`paths`（预测轨道与星下点）。

## 渲染要点

- 场景单位 km，浮动原点跟随焦点，对数深度缓冲覆盖 1 m 到 38 万 km。
- 发射场地表球冠相对工位 ECEF 构建，避免单精度抖动；与地球共用数字地表着色函数，近地与轨道视角无缝衔接。
- 天空穹顶随高度变稀薄，高空时地平线以下透明露出真实地表；泛光强度随相机高度调整。
