export enum MarketTrend {
  UPTREND = 'UPTREND',
  DOWNTREND = 'DOWNTREND',
  NEUTRAL = 'NEUTRAL'
}

export interface TrendAnalysisResult {
  trend: MarketTrend;
  confidence: number; // 0-100
  trendStrength: number; // -1 (strong downtrend) to +1 (strong uptrend)
  btcTrend: MarketTrend;
  altcoinTrends: Map<string, MarketTrend>;
  analysis: {
    smaCrossover: MarketTrend;
    priceVsMA: MarketTrend;
    multiTimeframe: MarketTrend;
  };
  timestamp: Date;
}

export interface KlineData {
  symbol: string;
  interval: string;
  openTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  closeTime: number;
}

export interface TrendConfig {
  symbols: string[];
  primaryTimeframe: string;
  confirmationTimeframe: string;
  shortSMA: number;
  longSMA: number;
  maLength: number;
}
