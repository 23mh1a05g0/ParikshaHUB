.PHONY: up down logs build test test-unit test-property test-integration runner load clean

up:
	docker compose up -d --build

down:
	docker compose down -v

logs:
	docker compose logs -f

build:
	npm run build

test:
	npm test

test-unit:
	npm run test:unit

test-property:
	npm run test:property

test-integration:
	npm run test:integration

runner:
	npm run runner -- $(ARGS)

load:
	npm run load

clean:
	docker compose down -v --remove-orphans
