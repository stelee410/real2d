# SPEC.md — Agent Visual Runtime（照片驱动的聊天角色动态引擎）

---

## 1. 产品定义

**Agent Visual Runtime** 是一个本地运行的前端/Node.js 可集成引擎，用于：

> 将 Agent 的状态（情绪 / 语气 / 行为）实时转化为“可视化角色表现”。

它不是图片生成器，而是一个**持续运行的视觉表现系统**。

---

## 2. 核心能力

系统必须支持：

```text
1. 照片驱动生成角色身份（一次性）
2. 基于模板的卡通角色渲染
3. 2D mesh 实时变形（人物）
4. 表情与动作实时驱动
5. WebSocket 长连接控制
6. HTML/CSS/SVG 场景与特效驱动
7. 多层渲染（角色 / 场景 / 道具 / 特效 / UI）
8. 本地运行，无云依赖
```

---

## 3. 系统结构

```text
Agent / Service
        ↓（状态 / 命令）
WebSocket
        ↓
Avatar Runtime Container（前端）
        ↓
---------------------------------
| Avatar Layer   （人物）        |
| Scene Layer    （背景）        |
| Prop Layer     （道具）        |
| Effect Layer   （特效）        |
| UI Layer       （UI组件）      |
---------------------------------
        ↓
Canvas / WebGL / DOM 渲染
```

---

## 4. 核心模块

### 4.1 Identity Engine（身份层）

职责：

```text
照片 → landmarks → 身份特征 → 控制点
```

输出：

```ts
type IdentityProfile = {
  controlPoints: Point[];
  faceFeatures: Record<string, number>;
};
```

⚠️ 仅初始化时执行一次

---

### 4.2 Template Engine（模板层）

职责：

```text
定义角色风格 + 图层 + mesh + 表情规则
```

模板结构：

```text
/template
  template.json
  layers/
  mesh.json
  expressions.json
```

---

### 4.3 Mesh Engine（核心）

职责：

```text
根据 identity + expression → 实时变形角色
```

实现：

* Delaunay + 仿射变换
* 可选 TPS 平滑

---

### 4.4 Expression Engine（表情）

输入：

```ts
type ExpressionState = {
  emotion: string;
  intensity: number;
  speaking: boolean;
};
```

输出：

```text
控制点偏移 + 图层切换
```

---

### 4.5 Motion Engine（动作）

支持：

```text
眨眼
头部轻微移动
呼吸动画
说话嘴型
```

---

### 4.6 Scene Engine（场景）

通过 HTML/CSS 控制：

```text
背景颜色
渐变
图片背景
时间氛围（早晚）
```

---

### 4.7 Prop Engine（道具）

支持：

```text
气泡
问号
汗滴
爱心
图标
```

实现方式：

* SVG / DOM 节点

---

### 4.8 Effect Engine（特效）

支持：

```text
闪光
震动线
粒子
弹跳动画
```

---

### 4.9 UI Layer（UI层）

包括：

```text
对话框
提示标签
状态文字
```

---

## 5. Runtime API（前端）

### 初始化

```ts
const avatar = new AvatarRuntime({
  container: "#app",
  template: "anime-girl-v1",
  photo: "./user.jpg",
  websocketUrl: "ws://localhost:3001/session/abc"
});
```

---

### 生命周期

```ts
avatar.init();
avatar.connect();
avatar.destroy();
```

---

### 状态更新

```ts
avatar.update({
  emotion: "happy",
  speaking: true,
  gaze: "center"
});
```

---

### 渲染

```ts
avatar.render();
```

或自动循环：

```ts
avatar.start();
```

---

## 6. WebSocket 协议

### 消息类型

#### 状态更新

```json
{
  "type": "state",
  "emotion": "thinking",
  "speaking": true,
  "gaze": "up_right",
  "intensity": 0.7
}
```

---

#### 表情命令

```json
{
  "type": "expression",
  "name": "smile",
  "duration": 2000
}
```

---

#### 场景控制

```json
{
  "type": "scene",
  "background": "night",
  "mood": "calm"
}
```

---

#### 特效

```json
{
  "type": "effect",
  "name": "sparkle",
  "duration": 1000
}
```

---

#### 道具

```json
{
  "type": "prop",
  "name": "question_mark",
  "position": "above_head"
}
```

---

## 7. AvatarState 标准

```ts
type AvatarState = {
  emotion?: "neutral" | "happy" | "sad" | "angry" | "thinking" | "surprised" | "shy";
  speaking?: boolean;
  gaze?: "center" | "left" | "right" | "up" | "down" | "up_right";
  intensity?: number;
  motion?: "idle" | "nod" | "shake" | "bounce";
};
```

---

## 8. 渲染策略

```text
人物：Canvas / WebGL
场景：HTML / CSS
特效：SVG / CSS Animation
UI：DOM
```

---

## 9. 优先级规则

```text
speaking > emotion > gaze > idle
```

---

## 10. 性能要求

```text
60 FPS 渲染
<16ms 每帧
延迟 <100ms（WebSocket）
```

---

## 11. 本地集成

必须支持：

```text
纯前端运行
Node.js 嵌入
无后端依赖
```

---

## 12. 错误处理

```ts
type RuntimeError =
  | "WEBSOCKET_DISCONNECTED"
  | "TEMPLATE_LOAD_FAILED"
  | "LANDMARK_FAILED"
  | "RENDER_FAILED";
```

---

## 13. 最小可交付版本

```text
1. 显示角色（Canvas）
2. WebSocket 控制
3. 支持 6 种情绪
4. 支持说话嘴型
5. 支持眨眼
6. 支持简单背景
7. 支持基础特效（问号 / 爱心）
```

---

## 14. 非目标

```text
不做3D
不做云服务
不做AI生成表情
不做复杂物理动画
```

---

## 15. 核心原则

```text
状态驱动 > 生成驱动
实时控制 > 静态输出
系统能力 > 单次结果
```

---

## 16. 一句话总结

> 一个由 Agent 状态实时驱动的本地动态角色视觉运行时系统。

---

