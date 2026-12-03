# Quote Reliability Studio. Run each long-running target (api, web) in its own terminal.
.PHONY: setup demo demo-reset api web test lint typecheck format samples eval-dev eval-models

API_PORT ?= 8000
WEB_PORT ?= 5173

setup:        ## install backend and frontend dependencies inside this folder
	cd backend && uv sync
	cd frontend && npm ci

demo:         ## load the prepared demo data (no key and no model calls needed)
	cd backend && uv run python ../scripts/load_demo.py

demo-reset:   ## reload the demo database (uploaded files stay in data/)
	cd backend && uv run python ../scripts/load_demo.py --replace

api:          ## backend on http://127.0.0.1:8000
	cd backend && uv run uvicorn studio.app:app --host 127.0.0.1 --port $(API_PORT)

web:          ## frontend on http://127.0.0.1:5173
	cd frontend && API_PORT=$(API_PORT) npm run dev -- --host 127.0.0.1 --port $(WEB_PORT)

test:
	cd backend && uv run pytest -q
	cd frontend && npm test

lint:
	cd backend && uv run ruff check . ../evals ../scripts ../synth
	cd backend && uv run ruff format --check . ../evals ../scripts ../synth
	cd frontend && npm run lint

typecheck:
	cd backend && uv run mypy studio
	cd frontend && npm run typecheck

format:
	cd backend && uv run ruff format . ../evals ../scripts ../synth
	cd frontend && npm run format

samples:      ## rebuild the development sample PDFs and their answer files
	cd backend && uv run python ../synth/generate_dev.py

eval-dev:     ## baselines and investigations on the development samples (paid model calls)
	cd evals && ../backend/.venv/bin/python baselines.py && ../backend/.venv/bin/python investigations.py

eval-models:  ## compare the three models on the development samples (paid model calls)
	cd evals && ../backend/.venv/bin/python model_comparison.py --run
