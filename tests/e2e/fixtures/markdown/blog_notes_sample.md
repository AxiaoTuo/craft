---
title: Blog-Notes 完整语法往返样本
type: concept
status: evergreen
tags:
  - 工程/编辑器
  - 测试/往返
summary: 覆盖 Blog-Notes 编辑器支持的全部 Markdown 块级与行内语法。
created: 2026-12-06
updated: 2026-12-06
---

# Blog-Notes 完整语法往返样本

## 排版与链接

正文支持 **加粗**、*斜体*、~~删除线~~、`行内代码`、[官方文档](https://example.com/docs)、行内公式 $E=mc^2$、双链 [[架构原则]] 以及别名双链 [[架构原则|第一性原理]]。

1. 第一条有序列表
2. 第二条有序列表

- 第一条无序列表
  - 嵌套条目
- 第二条无序列表

- [ ] 待办事项
- [x] 已完成事项

> 这是一段普通引用内容。

> [!NOTE]
> 这是一个提示 Callout。

```ts
export function identity(value: string): string {
  return value;
}
```

```mermaid
flowchart TD
  A --> B
```

$$
f(x) = x^2 + 1
$$

| 模块 | 状态 | 优先级 |
| :--- | :---: | ---: |
| 解析器 | 已完成 | 1 |
| 编辑器 | 已完成 | 2 |

![示意图](assets/diagram.png)
