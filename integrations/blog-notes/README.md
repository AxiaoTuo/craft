# Blog-Notes 校验器升级

主编台通过库内校验器的 `--json` 模式读取健康度。元数据编辑、派生笔记、闪念和发布登记需要校验器返回可用的 JSON 裁决。

```bash
git -C /Users/axiaotuo/AIProjects/Blog-Notes apply --check /Users/axiaotuo/Desktop/XT_Carft/integrations/blog-notes/validate-kb-json.patch
git -C /Users/axiaotuo/AIProjects/Blog-Notes apply /Users/axiaotuo/Desktop/XT_Carft/integrations/blog-notes/validate-kb-json.patch
python3 /Users/axiaotuo/AIProjects/Blog-Notes/90_System/scripts/validate_kb.py --check --json
```

重新打开主编台或点击「重新校验」，查看退出状态和校验详情。需要撤回脚本变更时，可以用 `git apply -R` 应用同一补丁。现有的文本报告、退出码和目录生成行为继续兼容原命令。

Rust 测试使用合成的九篇笔记样本，沿用当前六区结构和主要双链关系。仓库旧提交 `c74df72` 早于当前六区工作区。测试样本保留脱敏标题、模板和一张像素图，运行时先复制到新的临时目录。
