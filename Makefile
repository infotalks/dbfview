# DBFView —— 便捷入口
# 质量门: AI 编码产出以证据判定 (见 scripts/quality-gate.sh)

.PHONY: verify dev build

verify:
	bash scripts/quality-gate.sh

dev:
	npm run tauri dev

build:
	npm run tauri build
