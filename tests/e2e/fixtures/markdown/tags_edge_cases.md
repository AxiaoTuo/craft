# Tag Boundary Cases

Valid tags: #valid_tag #parent/child #中文标签

Invalid or ignored tags:
- Deep nesting: #a/b/c
- Spaces: #tag with space
- Emoji: #emoji🎉
- Pure numeric: #123
- Hex colors: #ff0000 #AABBCC

```text
#ignored_in_code
```

Inline code `#inline_code_ignored` should not be indexed.
