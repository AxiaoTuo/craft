# Malformed & Edge Cases 边界测试 🧪👨‍👩‍👧‍👦

Paragraph with Windows CRLF and special chars: <script>alert("xss")</script> & <img src=x onerror=alert(1)>

- [ ] Tri-state open
- [x] Tri-state done
- [-] Tri-state cancelled
- [X] Uppercase X done
- [] Malformed empty checkbox without space

..-
.--
---
=--
===

1. Level 1
  1. Level 2
    1. Level 3
      1. Level 4
        1. Level 5
          1. Level 6
            1. Level 7 deep nesting

$$ unclosed math equation without closing delimiter

```python
def unclosed_fence():
    return "still valid input without crash"
