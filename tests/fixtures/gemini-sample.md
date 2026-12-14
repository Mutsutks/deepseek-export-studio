# **示例对话：排版与标签**

[https\://gemini.google.com/app/abc123def456](https://gemini.google.com/app/abc123def456)

*用户提示词： 请介绍一个三层结构的方案*

回答： 下面按三层展开。 \--- \#\#\# 第一层：目标 先把目标说清楚，再谈手段。 \* \*\*约束一：\*\* 时间有限。 \* \*\*约束二：\*\* 资源有限。 \--- \#\#\# 第二层：方法 1\. 先做减法 2\. 再做加法 \> \*\*提示：\*\* 不要一次改太多。 \<ElicitationsGroup message="要继续吗？"\> \<Elicitation label="继续展开" query="继续"/\> \</ElicitationsGroup\>

\---

*用户提示词： 继续*

回答： 好的，这是第二段回答，包含一个代码块：

```js
const a = 1;
---
const b = 2;
```

\---

*用户提示词： 多谢*

回答： 不客气。
