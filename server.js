const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const math = require('mathjs');

const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, 'data');
const DATASETS_FILE = path.join(DATA_DIR, 'datasets.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function ensureDataFiles() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DATASETS_FILE)) {
    fs.writeFileSync(DATASETS_FILE, JSON.stringify([], null, 2));
  }
  if (!fs.existsSync(HISTORY_FILE)) {
    fs.writeFileSync(HISTORY_FILE, JSON.stringify([], null, 2));
  }
}
ensureDataFiles();

function readJsonFile(filePath) {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(content);
  } catch (e) {
    return [];
  }
}

function writeJsonFile(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
}

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
}

function linearRegression(points) {
  const n = points.length;
  let sumX = 0, sumY = 0, sumXY = 0, sumXX = 0;
  points.forEach(p => {
    sumX += p.x;
    sumY += p.y;
    sumXY += p.x * p.y;
    sumXX += p.x * p.x;
  });
  const slope = (n * sumXY - sumX * sumY) / (n * sumXX - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;
  return { a: slope, b: intercept };
}

function exponentialRegression(points) {
  const invalidPoints = points.filter(p => p.y <= 0);
  if (invalidPoints.length > 0) {
    const indices = invalidPoints.map((_, i) => {
      const idx = points.indexOf(invalidPoints[i]) + 1;
      return `#${idx}(y=${invalidPoints[i].y})`;
    }).join(', ');
    throw new Error(`指数拟合要求所有Y值必须大于0，存在非法点: ${indices}`);
  }
  const n = points.length;
  const logPoints = points.map(p => ({ x: p.x, y: Math.log(p.y) }));
  const linearResult = linearRegression(logPoints);
  return { a: Math.exp(linearResult.b), b: linearResult.a };
}

function quadraticRegression(points) {
  const n = points.length;
  const rows = points.map(p => [p.x * p.x, p.x, 1]);
  const A = math.matrix(rows);
  const b = math.matrix(points.map(p => p.y));
  const AT = math.transpose(A);
  const ATA = math.multiply(AT, A);
  const ATb = math.multiply(AT, b);
  try {
    const ATAInv = math.inv(ATA);
    const x = math.multiply(ATAInv, ATb);
    const result = x.toArray();
    return { a: result[0], b: result[1], c: result[2] };
  } catch (e) {
    return { a: 0, b: 0, c: 0 };
  }
}

function calculateMetrics(points, modelType, params) {
  const n = points.length;
  let yMean = 0;
  points.forEach(p => yMean += p.y);
  yMean /= n;

  let ssTotal = 0;
  let ssResidual = 0;
  const residuals = [];
  let maeSum = 0;
  let rmseSum = 0;

  points.forEach(p => {
    let predicted;
    switch (modelType) {
      case 'linear':
        predicted = params.a * p.x + params.b;
        break;
      case 'exponential':
        predicted = params.a * Math.exp(params.b * p.x);
        break;
      case 'quadratic':
        predicted = params.a * p.x * p.x + params.b * p.x + params.c;
        break;
    }
    const residual = p.y - predicted;
    residuals.push(residual);
    ssResidual += residual * residual;
    ssTotal += (p.y - yMean) * (p.y - yMean);
    maeSum += Math.abs(residual);
    rmseSum += residual * residual;
  });

  const rSquared = 1 - (ssResidual / ssTotal);
  const mse = ssResidual / n;
  const rmse = Math.sqrt(rmseSum / n);
  const mae = maeSum / n;

  const residualStd = math.std(residuals);

  const outliers = residuals.map((r, i) => {
    const zScore = Math.abs(r - math.mean(residuals)) / residualStd;
    return { index: i, isOutlier: zScore > 2, zScore: zScore, residual: r };
  });

  return { rSquared, mse, rmse, mae, residuals, outliers };
}

function calculateDataQualityBasic(points, totalRows) {
  const deductions = [];
  const suggestions = [];
  let score = 100;
  const n = points.length;

  if (n < 3) {
    const d = 25;
    score -= d;
    deductions.push({ dimension: '点数不足', deduction: d, detail: `仅${n}个数据点，远低于最低要求` });
    suggestions.push('至少需要3个数据点才能进行有意义的拟合分析');
  } else if (n < 5) {
    const d = 18;
    score -= d;
    deductions.push({ dimension: '点数偏少', deduction: d, detail: `${n}个数据点，样本量较小` });
    suggestions.push('建议增加至8个以上数据点以提高拟合可靠性');
  } else if (n < 8) {
    const d = 8;
    score -= d;
    deductions.push({ dimension: '点数一般', deduction: d, detail: `${n}个数据点，样本量适中但不够充裕` });
    suggestions.push('增加数据点可提升拟合结果的置信度');
  }

  let xRange = 0;
  let xRangeRatio = 0;
  if (n > 0) {
    const xs = points.map(p => p.x);
    xRange = Math.max(...xs) - Math.min(...xs);
    const xMean = xs.reduce((s, v) => s + v, 0) / n;
    xRangeRatio = xMean !== 0 ? xRange / Math.abs(xMean) : (xRange > 0 ? 1 : 0);
    if (xRange === 0) {
      const d = 20;
      score -= d;
      deductions.push({ dimension: 'X无覆盖范围', deduction: d, detail: '所有X值相同，无法进行有效拟合' });
      suggestions.push('确保X值覆盖一定范围，避免全部相同');
    } else if (xRangeRatio < 0.2 && xRangeRatio > 0) {
      const d = 10;
      score -= d;
      deductions.push({ dimension: 'X覆盖范围窄', deduction: d, detail: `X范围/均值比仅${(xRangeRatio * 100).toFixed(1)}%，覆盖范围过窄` });
      suggestions.push('扩大X的取值范围，使数据覆盖更广的区间');
    } else if (xRangeRatio < 0.5 && xRangeRatio >= 0.2) {
      const d = 5;
      score -= d;
      deductions.push({ dimension: 'X覆盖范围偏窄', deduction: d, detail: `X范围/均值比为${(xRangeRatio * 100).toFixed(1)}%，覆盖范围偏窄` });
      suggestions.push('适当扩大X取值范围可提升拟合泛化能力');
    }
  }

  let duplicateCount = 0;
  if (n > 0) {
    const xs = points.map(p => p.x);
    const xCountMap = {};
    xs.forEach(x => {
      const key = x.toString();
      xCountMap[key] = (xCountMap[key] || 0) + 1;
    });
    const duplicateGroups = Object.entries(xCountMap).filter(([, count]) => count > 1);
    duplicateCount = duplicateGroups.reduce((sum, [, count]) => sum + (count - 1), 0);
    if (duplicateCount > 0) {
      const d = Math.min(15, duplicateCount * 5);
      score -= d;
      const dupValues = duplicateGroups.map(([val, count]) => `X=${val}(${count}次)`).join('、');
      deductions.push({ dimension: '重复X值', deduction: d, detail: `${duplicateCount}个重复X值: ${dupValues}` });
      suggestions.push('检查重复X值是否为录入错误，或考虑取重复X处Y的均值');
    }
  }

  if (totalRows && totalRows > n) {
    const missingCount = totalRows - n;
    const missingRatio = missingCount / totalRows;
    if (missingRatio > 0.3) {
      const d = 15;
      score -= d;
      deductions.push({ dimension: '缺失值过多', deduction: d, detail: `${missingCount}/${totalRows}行数据不完整(${(missingRatio * 100).toFixed(1)}%)` });
      suggestions.push('大量数据行存在缺失值，请补全X和Y值');
    } else if (missingCount > 0) {
      const d = Math.min(10, missingCount * 3);
      score -= d;
      deductions.push({ dimension: '存在缺失值', deduction: d, detail: `${missingCount}/${totalRows}行数据不完整` });
      suggestions.push('补全缺失的X或Y值可提升数据完整性');
    }
  }

  let outlierCount = 0;
  let outlierRatio = 0;
  if (n >= 4) {
    const ys = points.map(p => p.y);
    const yMean = ys.reduce((s, v) => s + v, 0) / n;
    const yVariance = ys.reduce((s, v) => s + (v - yMean) ** 2, 0) / n;
    const yStd = Math.sqrt(yVariance);
    if (yStd > 0) {
      ys.forEach(y => {
        const zScore = Math.abs(y - yMean) / yStd;
        if (zScore > 2) outlierCount++;
      });
      outlierRatio = outlierCount / n;
      if (outlierRatio > 0.3) {
        const d = 15;
        score -= d;
        deductions.push({ dimension: '疑似异常点过多', deduction: d, detail: `${outlierCount}/${n}个疑似异常点(${(outlierRatio * 100).toFixed(1)}%)，占比过高` });
        suggestions.push('Y值离散度过大，请检查测量或录入是否有系统性错误');
      } else if (outlierRatio > 0.15) {
        const d = 10;
        score -= d;
        deductions.push({ dimension: '疑似异常点偏多', deduction: d, detail: `${outlierCount}/${n}个疑似异常点(${(outlierRatio * 100).toFixed(1)}%)` });
        suggestions.push('部分Y值偏离较大，建议复核数据准确性');
      } else if (outlierCount > 0) {
        const d = Math.min(5, outlierCount * 2);
        score -= d;
        deductions.push({ dimension: '存在疑似异常点', deduction: d, detail: `${outlierCount}/${n}个疑似异常点(${(outlierRatio * 100).toFixed(1)}%)` });
        suggestions.push('少量异常点可接受，拟合后可进一步确认');
      }
    }
  }

  deductions.push({ dimension: '残差趋势待评估', deduction: 0, detail: '需执行拟合后才能评估残差趋势和模型适配度' });
  suggestions.push('执行拟合后可获得完整的数据质量评估，包括残差分析和异常点检测');

  score = Math.max(0, Math.min(100, score));

  let grade, gradeLabel, gradeColor;
  if (score >= 90) { grade = 'A'; gradeLabel = '优秀(录入评估)'; gradeColor = '#10b981'; }
  else if (score >= 75) { grade = 'B'; gradeLabel = '良好(录入评估)'; gradeColor = '#3b82f6'; }
  else if (score >= 60) { grade = 'C'; gradeLabel = '一般(录入评估)'; gradeColor = '#f59e0b'; }
  else if (score >= 40) { grade = 'D'; gradeLabel = '较差(录入评估)'; gradeColor = '#f97316'; }
  else { grade = 'E'; gradeLabel = '不可靠(录入评估)'; gradeColor = '#ef4444'; }

  return {
    score,
    grade,
    gradeLabel,
    gradeColor,
    deductions,
    suggestions,
    isPreliminary: true,
    details: {
      pointCount: n,
      xRange: xRange,
      xRangeRatio: xRangeRatio,
      duplicateXCount: duplicateCount,
      outlierCount: outlierCount,
      outlierRatio: outlierRatio
    }
  };
}

function calculateDataQuality(points, residuals, outliers, totalRows) {
  const deductions = [];
  const suggestions = [];
  let score = 100;
  const n = points.length;

  if (n < 3) {
    const d = 25;
    score -= d;
    deductions.push({ dimension: '点数不足', deduction: d, detail: `仅${n}个数据点，远低于最低要求` });
    suggestions.push('至少需要3个数据点才能进行有意义的拟合分析');
  } else if (n < 5) {
    const d = 18;
    score -= d;
    deductions.push({ dimension: '点数偏少', deduction: d, detail: `${n}个数据点，样本量较小` });
    suggestions.push('建议增加至8个以上数据点以提高拟合可靠性');
  } else if (n < 8) {
    const d = 8;
    score -= d;
    deductions.push({ dimension: '点数一般', deduction: d, detail: `${n}个数据点，样本量适中但不够充裕` });
    suggestions.push('增加数据点可提升拟合结果的置信度');
  }

  const xs = points.map(p => p.x);
  const xRange = Math.max(...xs) - Math.min(...xs);
  const xMean = xs.reduce((s, v) => s + v, 0) / n;
  const xRangeRatio = xMean !== 0 ? xRange / Math.abs(xMean) : (xRange > 0 ? 1 : 0);
  if (xRange === 0) {
    const d = 20;
    score -= d;
    deductions.push({ dimension: 'X无覆盖范围', deduction: d, detail: '所有X值相同，无法进行有效拟合' });
    suggestions.push('确保X值覆盖一定范围，避免全部相同');
  } else if (xRangeRatio < 0.2 && xRangeRatio > 0) {
    const d = 10;
    score -= d;
    deductions.push({ dimension: 'X覆盖范围窄', deduction: d, detail: `X范围/均值比仅${(xRangeRatio * 100).toFixed(1)}%，覆盖范围过窄` });
    suggestions.push('扩大X的取值范围，使数据覆盖更广的区间');
  } else if (xRangeRatio < 0.5 && xRangeRatio >= 0.2) {
    const d = 5;
    score -= d;
    deductions.push({ dimension: 'X覆盖范围偏窄', deduction: d, detail: `X范围/均值比为${(xRangeRatio * 100).toFixed(1)}%，覆盖范围偏窄` });
    suggestions.push('适当扩大X取值范围可提升拟合泛化能力');
  }

  const xCountMap = {};
  xs.forEach(x => {
    const key = x.toString();
    xCountMap[key] = (xCountMap[key] || 0) + 1;
  });
  const duplicateGroups = Object.entries(xCountMap).filter(([, count]) => count > 1);
  const duplicateCount = duplicateGroups.reduce((sum, [, count]) => sum + (count - 1), 0);
  if (duplicateCount > 0) {
    const d = Math.min(15, duplicateCount * 5);
    score -= d;
    const dupValues = duplicateGroups.map(([val, count]) => `X=${val}(${count}次)`).join('、');
    deductions.push({ dimension: '重复X值', deduction: d, detail: `${duplicateCount}个重复X值: ${dupValues}` });
    suggestions.push('检查重复X值是否为录入错误，或考虑取重复X处Y的均值');
  }

  if (totalRows && totalRows > n) {
    const missingCount = totalRows - n;
    const missingRatio = missingCount / totalRows;
    if (missingRatio > 0.3) {
      const d = 15;
      score -= d;
      deductions.push({ dimension: '缺失值过多', deduction: d, detail: `${missingCount}/${totalRows}行数据不完整(${(missingRatio * 100).toFixed(1)}%)` });
      suggestions.push('大量数据行存在缺失值，请补全X和Y值');
    } else if (missingCount > 0) {
      const d = Math.min(10, missingCount * 3);
      score -= d;
      deductions.push({ dimension: '存在缺失值', deduction: d, detail: `${missingCount}/${totalRows}行数据不完整` });
      suggestions.push('补全缺失的X或Y值可提升数据完整性');
    }
  }

  const outlierCount = outliers.filter(o => o.isOutlier).length;
  const outlierRatio = outlierCount / n;
  if (outlierRatio > 0.3) {
    const d = 20;
    score -= d;
    deductions.push({ dimension: '异常点过多', deduction: d, detail: `${outlierCount}/${n}个异常点(${(outlierRatio * 100).toFixed(1)}%)，占比过高` });
    suggestions.push('数据中异常点过多，请检查测量或录入是否有系统性错误');
  } else if (outlierRatio > 0.15) {
    const d = 12;
    score -= d;
    deductions.push({ dimension: '异常点偏多', deduction: d, detail: `${outlierCount}/${n}个异常点(${(outlierRatio * 100).toFixed(1)}%)` });
    suggestions.push('检查异常点是否为测量错误，考虑剔除后重新拟合');
  } else if (outlierCount > 0) {
    const d = Math.min(8, outlierCount * 4);
    score -= d;
    deductions.push({ dimension: '存在异常点', deduction: d, detail: `${outlierCount}/${n}个异常点(${(outlierRatio * 100).toFixed(1)}%)` });
    suggestions.push('少量异常点可接受，关注其是否影响拟合结果');
  }

  if (residuals && residuals.length >= 4) {
    const half = Math.floor(residuals.length / 2);
    const firstHalf = residuals.slice(0, half);
    const secondHalf = residuals.slice(half);
    const meanFirst = firstHalf.reduce((s, v) => s + v, 0) / firstHalf.length;
    const meanSecond = secondHalf.reduce((s, v) => s + v, 0) / secondHalf.length;
    const residualStd = math.std(residuals);
    const trendDiff = Math.abs(meanSecond - meanFirst);
    if (residualStd > 0) {
      const trendRatio = trendDiff / residualStd;
      if (trendRatio > 1.0) {
        const d = 15;
        score -= d;
        deductions.push({ dimension: '残差趋势明显', deduction: d, detail: `残差前后半段均值差/${(trendRatio * 100).toFixed(1)}%，呈系统性偏移` });
        suggestions.push('残差存在明显趋势，当前模型可能不适合该数据，尝试更换模型类型');
      } else if (trendRatio > 0.5) {
        const d = 7;
        score -= d;
        deductions.push({ dimension: '残差有趋势', deduction: d, detail: `残差前后半段均值差/标准差=${trendRatio.toFixed(2)}，有轻微系统偏移` });
        suggestions.push('残差有轻微趋势，可考虑尝试其他拟合模型对比');
      }
    }

    let monotonicCount = 0;
    for (let i = 1; i < residuals.length; i++) {
      if ((residuals[i] - residuals[i - 1]) * (residuals[i] > residuals[i - 1] ? 1 : -1) > 0) {
        monotonicCount++;
      }
    }
    const signChanges = residuals.filter((r, i) => i > 0 && r * residuals[i - 1] < 0).length;
    const expectedChanges = (residuals.length - 1) * 0.5;
    if (signChanges < expectedChanges * 0.3) {
      const d = 8;
      score -= d;
      deductions.push({ dimension: '残差符号变化少', deduction: d, detail: `仅${signChanges}次符号变化(期望≈${expectedChanges.toFixed(0)}次)，残差非随机分布` });
      suggestions.push('残差未随机分布在零线两侧，模型可能遗漏了系统性成分');
    }
  }

  score = Math.max(0, Math.min(100, score));

  let grade, gradeLabel, gradeColor;
  if (score >= 90) { grade = 'A'; gradeLabel = '优秀'; gradeColor = '#10b981'; }
  else if (score >= 75) { grade = 'B'; gradeLabel = '良好'; gradeColor = '#3b82f6'; }
  else if (score >= 60) { grade = 'C'; gradeLabel = '一般'; gradeColor = '#f59e0b'; }
  else if (score >= 40) { grade = 'D'; gradeLabel = '较差'; gradeColor = '#f97316'; }
  else { grade = 'E'; gradeLabel = '不可靠'; gradeColor = '#ef4444'; }

  return {
    score,
    grade,
    gradeLabel,
    gradeColor,
    deductions,
    suggestions,
    details: {
      pointCount: n,
      xRange: xRange,
      xRangeRatio: xRangeRatio,
      duplicateXCount: duplicateCount,
      outlierCount: outlierCount,
      outlierRatio: outlierRatio
    }
  };
}

function generateCurvePoints(points, modelType, params, numPoints = 100) {
  const xs = points.map(p => p.x);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const range = maxX - minX || 1;
  const extendedMin = minX - range * 0.1;
  const extendedMax = maxX + range * 0.1;
  const step = (extendedMax - extendedMin) / (numPoints - 1);
  const curvePoints = [];
  for (let i = 0; i < numPoints; i++) {
    const x = extendedMin + i * step;
    let y;
    switch (modelType) {
      case 'linear':
        y = params.a * x + params.b;
        break;
      case 'exponential':
        y = params.a * Math.exp(params.b * x);
        break;
      case 'quadratic':
        y = params.a * x * x + params.b * x + params.c;
        break;
    }
    curvePoints.push({ x, y });
  }
  return curvePoints;
}

app.get('/api/datasets', (req, res) => {
  const datasets = readJsonFile(DATASETS_FILE);
  res.json(datasets);
});

app.post('/api/datasets', (req, res) => {
  const { name, points } = req.body;
  if (!name || !points || !Array.isArray(points)) {
    return res.status(400).json({ error: '缺少必要参数' });
  }
  const datasets = readJsonFile(DATASETS_FILE);
  const dataset = {
    id: generateId(),
    name,
    points,
    createdAt: new Date().toISOString()
  };
  datasets.push(dataset);
  writeJsonFile(DATASETS_FILE, datasets);
  res.json(dataset);
});

app.put('/api/datasets/:id', (req, res) => {
  const { id } = req.params;
  const { name, points } = req.body;
  const datasets = readJsonFile(DATASETS_FILE);
  const index = datasets.findIndex(d => d.id === id);
  if (index === -1) {
    return res.status(404).json({ error: '数据集不存在' });
  }
  datasets[index].name = name || datasets[index].name;
  datasets[index].points = points || datasets[index].points;
  datasets[index].updatedAt = new Date().toISOString();
  writeJsonFile(DATASETS_FILE, datasets);
  res.json(datasets[index]);
});

app.delete('/api/datasets/:id', (req, res) => {
  const { id } = req.params;
  let datasets = readJsonFile(DATASETS_FILE);
  const initialLength = datasets.length;
  datasets = datasets.filter(d => d.id !== id);
  if (datasets.length === initialLength) {
    return res.status(404).json({ error: '数据集不存在' });
  }
  writeJsonFile(DATASETS_FILE, datasets);
  res.json({ success: true });
});

app.post('/api/check-quality', (req, res) => {
  const { points, totalRows } = req.body;
  if (!points || !Array.isArray(points)) {
    return res.status(400).json({ error: '缺少数据点参数' });
  }
  const validPoints = points.filter(p => !isNaN(p.x) && !isNaN(p.y) && typeof p.x === 'number' && typeof p.y === 'number');
  const quality = calculateDataQualityBasic(validPoints, totalRows);
  res.json(quality);
});

app.post('/api/fit', (req, res) => {
  const { datasetId, points, modelType, datasetName, totalRows } = req.body;
  if (!points || !Array.isArray(points) || points.length < 2) {
    return res.status(400).json({ error: '至少需要2个数据点' });
  }
  if (!modelType) {
    return res.status(400).json({ error: '请选择拟合模型' });
  }

  let params;
  let modelEquation;

  try {
    switch (modelType) {
      case 'linear':
        params = linearRegression(points);
        modelEquation = `y = ${params.a.toFixed(6)}x + ${params.b.toFixed(6)}`;
        break;
      case 'exponential':
        params = exponentialRegression(points);
        modelEquation = `y = ${params.a.toFixed(6)} · e^(${params.b.toFixed(6)}x)`;
        break;
      case 'quadratic':
        params = quadraticRegression(points);
        modelEquation = `y = ${params.a.toFixed(6)}x² + ${params.b.toFixed(6)}x + ${params.c.toFixed(6)}`;
        break;
      default:
        return res.status(400).json({ error: '不支持的模型类型' });
    }
  } catch (e) {
    return res.status(400).json({ error: '拟合计算失败: ' + e.message });
  }

  const metrics = calculateMetrics(points, modelType, params);
  const dataQuality = calculateDataQuality(points, metrics.residuals, metrics.outliers, totalRows);
  const curvePoints = generateCurvePoints(points, modelType, params);

  const result = {
    id: generateId(),
    datasetId: datasetId || null,
    datasetName: datasetName || '未命名数据集',
    modelType,
    params,
    modelEquation,
    metrics: {
      rSquared: metrics.rSquared,
      mse: metrics.mse,
      rmse: metrics.rmse,
      mae: metrics.mae
    },
    residuals: metrics.residuals,
    outliers: metrics.outliers,
    curvePoints,
    dataQuality,
    points,
    createdAt: new Date().toISOString()
  };

  const history = readJsonFile(HISTORY_FILE);
  history.unshift(result);
  if (history.length > 50) {
    history.length = 50;
  }
  writeJsonFile(HISTORY_FILE, history);

  res.json(result);
});

app.get('/api/history', (req, res) => {
  const history = readJsonFile(HISTORY_FILE);
  const summaries = history.map(h => ({
    id: h.id,
    datasetId: h.datasetId,
    datasetName: h.datasetName,
    modelType: h.modelType,
    modelEquation: h.modelEquation,
    metrics: h.metrics,
    dataQuality: h.dataQuality ? { score: h.dataQuality.score, grade: h.dataQuality.grade, gradeLabel: h.dataQuality.gradeLabel } : null,
    pointsCount: h.points.length,
    createdAt: h.createdAt
  }));
  res.json(summaries);
});

app.get('/api/history/:id', (req, res) => {
  const { id } = req.params;
  const history = readJsonFile(HISTORY_FILE);
  const result = history.find(h => h.id === id);
  if (!result) {
    return res.status(404).json({ error: '记录不存在' });
  }
  res.json(result);
});

app.delete('/api/history/:id', (req, res) => {
  const { id } = req.params;
  let history = readJsonFile(HISTORY_FILE);
  const initialLength = history.length;
  history = history.filter(h => h.id !== id);
  if (history.length === initialLength) {
    return res.status(404).json({ error: '记录不存在' });
  }
  writeJsonFile(HISTORY_FILE, history);
  res.json({ success: true });
});

app.listen(PORT, () => {
  console.log(`实验曲线拟合台 服务器已启动: http://localhost:${PORT}`);
});
