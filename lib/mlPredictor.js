'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { extractFeatures } = require('../ml/train_models');

const MODEL_PATH = path.join(__dirname, '..', 'ml', 'models.json');
let cachedArtifact = null;

function loadModels() {
  if (!cachedArtifact) {
    if (!fs.existsSync(MODEL_PATH)) return null;
    cachedArtifact = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
  }
  return cachedArtifact;
}

function reloadModels() {
  cachedArtifact = null;
  return loadModels();
}

function sigmoid(z) {
  const c = Math.max(-30, Math.min(30, z));
  return 1 / (1 + Math.exp(-c));
}

function scaleRow(row, scaler) {
  return row.map((v, j) => (v - scaler.mean[j]) / scaler.std[j]);
}

function evalTree(row, node) {
  while (!node.leaf) {
    node = row[node.f] <= node.t ? node.l : node.r;
  }
  return node.p;
}

function predictLR(rowScaled, model) {
  let z = model.bias;
  for (let j = 0; j < model.weights.length; j += 1) z += model.weights[j] * rowScaled[j];
  return sigmoid(z);
}

function predictGNB(row, model) {
  const logProbs = model.classes.map((c) => {
    let lp = Math.log(c.prior);
    for (let j = 0; j < row.length; j += 1) {
      const v = c.var[j];
      lp += -0.5 * Math.log(2 * Math.PI * v) - ((row[j] - c.mean[j]) ** 2) / (2 * v);
    }
    return lp;
  });
  const m = Math.max(logProbs[0], logProbs[1]);
  return Math.exp(logProbs[1] - m) / (Math.exp(logProbs[0] - m) + Math.exp(logProbs[1] - m));
}

function predictRF(row, rfModel) {
  let sum = 0;
  for (const tree of rfModel.trees) sum += evalTree(row, tree);
  return sum / rfModel.trees.length;
}

function predictClaim(input) {
  const art = loadModels();
  if (!art) {
    return { available: false, error: 'ML models not trained yet. Run node ml/train_models.js' };
  }

  const raw = extractFeatures(input);
  const scaled = scaleRow(raw, art.scaler);

  const pLR = predictLR(scaled, art.models.logistic_regression);
  const pGNB = predictGNB(raw, art.models.gaussian_nb);
  const pRF = predictRF(raw, art.models.random_forest);
  const w = art.ensemble_weights;
  const pEns = w.rf * pRF + w.lr * pLR + w.gnb * pGNB;

  const pct = (v) => Number((v * 100).toFixed(1));
  const ensThreshold = art.metrics.ensemble.threshold;
  const verdict = pEns >= ensThreshold ? 'Likely Fraudulent' : 'Likely Legitimate';
  const riskLevel = pEns >= 0.65 ? 'Critical' : pEns >= ensThreshold ? 'High' : pEns >= 0.25 ? 'Medium' : 'Low';

  // Top contributing features via LR standardized contribution
  const contributions = art.feature_names.map((name, i) => ({
    name,
    label: art.feature_labels[name] || name,
    value: Number(raw[i].toFixed(2)),
    impact: Number((art.models.logistic_regression.weights[i] * scaled[i]).toFixed(3)),
  })).sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact)).slice(0, 6);

  return {
    available: true,
    verdict,
    risk_level: riskLevel,
    threshold_pct: Math.round(ensThreshold * 100),
    probabilities: {
      ensemble: pct(pEns),
      random_forest: pct(pRF),
      logistic_regression: pct(pLR),
      gaussian_nb: pct(pGNB),
    },
    contributions,
  };
}

function getModelSummary() {
  const art = loadModels();
  if (!art) return { available: false };
  return {
    available: true,
    trained_at: art.trained_at,
    dataset: art.dataset,
    train_rows: art.train_rows,
    test_rows: art.test_rows,
    training_ms: art.training_ms,
    ensemble_weights: art.ensemble_weights,
    metrics: art.metrics,
    feature_importance: art.feature_importance,
    feature_count: art.feature_names.length,
    tree_count: art.models.random_forest.trees.length,
  };
}

module.exports = {
  loadModels,
  reloadModels,
  predictClaim,
  getModelSummary,
};
