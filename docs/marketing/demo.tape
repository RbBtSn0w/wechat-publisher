# Charm VHS script for @rbbtsn0w/wechat-publisher (~30s terminal demo)
# Record with: vhs docs/marketing/demo.tape
# Prerequisites:
#   - Node.js >= 22.14.0
#   - `wechat-pub` available on PATH (or linked via `npm link`)
#   - Demo working directory containing `wechat.config.yml` and `_posts/article.md`

Output docs/marketing/demo.gif

Set Shell "zsh"
Set FontSize 15
Set Width 1200
Set Height 720
Set Padding 20
Set Theme "Catppuccin Mocha"
Set TypingSpeed 35ms

# 1. Environment & connectivity check (~8s)
Type "# 1. Diagnose Node.js, .env shadowing, XDG dirs & connectivity"
Enter
Sleep 600ms
Type "wechat-pub doctor --offline"
Enter
Sleep 4500ms

# 2. Zero-credential local HTML preview (~10s)
Type "# 2. Export standalone HTML preview (no WeChat AppID required)"
Enter
Sleep 600ms
Type "wechat-pub export _posts/article.md --output preview.html --theme apple"
Enter
Sleep 5500ms

# 3. Safe Draft Box preflight (~10s)
Type "# 3. Preflight Draft Box sync locally with --dry-run"
Enter
Sleep 600ms
Type "wechat-pub sync _posts/article.md --dry-run"
Enter
Sleep 5500ms
