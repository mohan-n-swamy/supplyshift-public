.PHONY: start

NPM_ENV := CI=1 npm_config_cache=$(CURDIR)/.npm-cache npm_config_update_notifier=false

.env:
	cp .env.example .env

node_modules/.deps: package.json
	$(NPM_ENV) npm install --no-audit --no-fund
	touch $@

start: .env node_modules/.deps
	$(NPM_ENV) npm run demo
	$(NPM_ENV) npm test
	$(NPM_ENV) npm run lint
