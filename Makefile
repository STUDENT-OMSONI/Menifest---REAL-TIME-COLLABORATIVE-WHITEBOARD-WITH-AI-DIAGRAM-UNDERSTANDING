.PHONY: setup build run dev test eval train
setup:        ## install everything
	pip install -r backend/requirements.txt
	cd frontend && npm install
build:        ## production build of the front end
	cd frontend && npm run build
run: build    ## serve app + API on http://localhost:8000
	python -m uvicorn app.main:app --app-dir backend --port 8000
dev:          ## API with reload (8000) + Vite (5173); open 5173
	python -m uvicorn app.main:app --app-dir backend --port 8000 --reload & cd frontend && npm run dev
test:
	cd backend && python -m pytest -q && cd ../frontend && npm test
eval:         ## the three measurements from the synopsis (server must be running for latency)
	cd backend && python -m eval.ddl_correctness && python -m eval.recognition
	cd frontend && node scripts/latency.mjs
train:        ## retrain the shape CNN (needs requirements-train.txt)
	cd backend && python -m ml.train
