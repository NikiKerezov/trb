import { Logger } from 'winston';
import axios from 'axios';
import { MarketTrend, TrendAnalysisResult, KlineData, TrendConfig } from '../types/trend';

export class TrendAnalyzer {
  private logger: Logger;
  private baseUrl: string;
  private config: TrendConfig;
  private lastAnalysis: TrendAnalysisResult | null = null;

  constructor(logger: Logger, testnet: boolean = false) {
    this.logger = logger;
    this.baseUrl = testnet
      ? 'https://api-testnet.bybit.com'
      : 'https://api.bybit.com';

    // Configuration for trend analysis
    this.config = {
      symbols: ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'XRPUSDT', 'ADAUSDT'],
      primaryTimeframe: '240', // 4h in minutes
      confirmationTimeframe: 'D', // Daily
      shortSMA: 20,
      longSMA: 50,
      maLength: 50
    };
  }

  /**
   * Main method to analyze market trend
   * Combines multiple analysis methods and returns overall trend
   */
  public async analyzeMarketTrend(): Promise<TrendAnalysisResult> {
    try {
      this.logger.info('Starting market trend analysis...');

      // Analyze Bitcoin (most important)
      const btcTrend = await this.analyzeSymbol('BTCUSDT');

      // Analyze top altcoins
      const altcoinTrends = new Map<string, MarketTrend>();
      const altcoinSymbols = this.config.symbols.slice(1); // Skip BTC

      for (const symbol of altcoinSymbols) {
        try {
          const trend = await this.analyzeSymbol(symbol);
          altcoinTrends.set(symbol, trend);
          this.logger.debug(`${symbol} trend: ${trend}`);
        } catch (error) {
          this.logger.warn(`Failed to analyze ${symbol}, skipping`, { error });
        }
      }

      // Calculate overall trend with weighted scoring
      const { trend: overallTrend, strength: trendStrength } = this.calculateOverallTrend(btcTrend, altcoinTrends);
      const confidence = this.calculateConfidence(btcTrend, altcoinTrends);

      const result: TrendAnalysisResult = {
        trend: overallTrend,
        confidence,
        trendStrength,
        btcTrend,
        altcoinTrends,
        analysis: {
          smaCrossover: btcTrend, // Will be enhanced with individual method results
          priceVsMA: btcTrend,
          multiTimeframe: btcTrend
        },
        timestamp: new Date()
      };

      this.lastAnalysis = result;

      this.logger.info('Market trend analysis completed', {
        trend: overallTrend,
        trendStrength: trendStrength.toFixed(2),
        confidence: `${confidence}%`,
        btcTrend,
        altcoinTrends: Array.from(altcoinTrends.entries())
      });

      return result;
    } catch (error) {
      this.logger.error('Error analyzing market trend', { error });
      // Return last known analysis or default to NEUTRAL
      if (this.lastAnalysis) {
        this.logger.warn('Returning last known trend analysis');
        return this.lastAnalysis;
      }
      return this.getDefaultTrendResult();
    }
  }

  /**
   * Analyze a single symbol using combined methods
   */
  private async analyzeSymbol(symbol: string): Promise<MarketTrend> {
    // Method 1: SMA Crossover (20 vs 50)
    const smaCrossover = await this.analyzeSMACrossover(symbol);

    // Method 2: Price vs MA (50-period)
    const priceVsMA = await this.analyzePriceVsMA(symbol);

    // Method 3: Multi-timeframe analysis
    const multiTimeframe = await this.analyzeMultiTimeframe(symbol);

    // Combine results using voting system
    const trends = [smaCrossover, priceVsMA, multiTimeframe];
    const uptrends = trends.filter(t => t === MarketTrend.UPTREND).length;
    const downtrends = trends.filter(t => t === MarketTrend.DOWNTREND).length;

    this.logger.debug(`${symbol} analysis: SMA=${smaCrossover}, Price=${priceVsMA}, MTF=${multiTimeframe}`);

    // Majority voting
    if (uptrends >= 2) return MarketTrend.UPTREND;
    if (downtrends >= 2) return MarketTrend.DOWNTREND;
    return MarketTrend.NEUTRAL;
  }

  /**
   * Method 1: SMA Crossover Analysis
   * Compare 20-period SMA vs 50-period SMA
   */
  private async analyzeSMACrossover(symbol: string): Promise<MarketTrend> {
    const klines = await this.fetchKlines(symbol, this.config.primaryTimeframe, 60);

    const closes = klines.map(k => parseFloat(k.close));
    const shortSMA = this.calculateSMA(closes, this.config.shortSMA);
    const longSMA = this.calculateSMA(closes, this.config.longSMA);

    if (shortSMA > longSMA) {
      return MarketTrend.UPTREND;
    } else if (shortSMA < longSMA) {
      return MarketTrend.DOWNTREND;
    }
    return MarketTrend.NEUTRAL;
  }

  /**
   * Method 2: Price vs Moving Average
   * Check if current price is above/below 50-period MA
   */
  private async analyzePriceVsMA(symbol: string): Promise<MarketTrend> {
    const klines = await this.fetchKlines(symbol, this.config.primaryTimeframe, 60);

    const closes = klines.map(k => parseFloat(k.close));
    if (closes.length === 0) {
      throw new Error(`No price data available for ${symbol}`);
    }

    const currentPrice = closes[closes.length - 1]!; // Non-null assertion after length check
    const ma50 = this.calculateSMA(closes, this.config.maLength);

    // Additional check: is price trending away or toward MA?
    const priceDistance = ((currentPrice - ma50) / ma50) * 100;

    if (currentPrice > ma50 && priceDistance > 0.5) {
      return MarketTrend.UPTREND;
    } else if (currentPrice < ma50 && priceDistance < -0.5) {
      return MarketTrend.DOWNTREND;
    }
    return MarketTrend.NEUTRAL;
  }

  /**
   * Method 3: Multi-timeframe Analysis
   * Analyze both 4h and Daily timeframes for consensus
   */
  private async analyzeMultiTimeframe(symbol: string): Promise<MarketTrend> {
    // Analyze primary timeframe (4h)
    const primary = await this.getTimeframeTrend(symbol, this.config.primaryTimeframe);

    // Analyze confirmation timeframe (Daily)
    const confirmation = await this.getTimeframeTrend(symbol, this.config.confirmationTimeframe);

    // Both must agree for strong signal
    if (primary === MarketTrend.UPTREND && confirmation === MarketTrend.UPTREND) {
      return MarketTrend.UPTREND;
    } else if (primary === MarketTrend.DOWNTREND && confirmation === MarketTrend.DOWNTREND) {
      return MarketTrend.DOWNTREND;
    }

    // If they disagree, trust the higher timeframe more
    return confirmation;
  }

  /**
   * Get trend for a specific timeframe using price vs MA
   */
  private async getTimeframeTrend(symbol: string, interval: string): Promise<MarketTrend> {
    const klines = await this.fetchKlines(symbol, interval, 60);
    const closes = klines.map(k => parseFloat(k.close));

    if (closes.length === 0) {
      throw new Error(`No price data available for ${symbol} on ${interval} timeframe`);
    }

    const currentPrice = closes[closes.length - 1]!; // Non-null assertion after length check
    const ma = this.calculateSMA(closes, 50);

    if (currentPrice > ma) {
      return MarketTrend.UPTREND;
    } else if (currentPrice < ma) {
      return MarketTrend.DOWNTREND;
    }
    return MarketTrend.NEUTRAL;
  }

  /**
   * Calculate overall market trend using weighted approach
   * BTC has more weight than altcoins
   * Returns both the trend classification and the raw strength score
   */
  private calculateOverallTrend(
    btcTrend: MarketTrend,
    altcoinTrends: Map<string, MarketTrend>
  ): { trend: MarketTrend; strength: number } {
    // BTC weight: 60%, Altcoins combined: 40%
    const btcWeight = 0.6;
    const altcoinWeight = 0.4;

    let score = 0;

    // BTC contribution
    if (btcTrend === MarketTrend.UPTREND) score += btcWeight;
    else if (btcTrend === MarketTrend.DOWNTREND) score -= btcWeight;

    // Altcoin contribution
    const altcoinScores = Array.from(altcoinTrends.values());
    const altcoinUptrends = altcoinScores.filter(t => t === MarketTrend.UPTREND).length;
    const altcoinDowntrends = altcoinScores.filter(t => t === MarketTrend.DOWNTREND).length;

    const altcoinRatio = (altcoinUptrends - altcoinDowntrends) / altcoinScores.length;
    score += altcoinWeight * altcoinRatio;

    // Determine trend based on score
    let trend: MarketTrend;
    if (score > 0.2) trend = MarketTrend.UPTREND;
    else if (score < -0.2) trend = MarketTrend.DOWNTREND;
    else trend = MarketTrend.NEUTRAL;

    return { trend, strength: score };
  }

  /**
   * Calculate confidence level (0-100) based on consensus
   */
  private calculateConfidence(
    btcTrend: MarketTrend,
    altcoinTrends: Map<string, MarketTrend>
  ): number {
    const allTrends = [btcTrend, ...Array.from(altcoinTrends.values())];
    const uptrends = allTrends.filter(t => t === MarketTrend.UPTREND).length;
    const downtrends = allTrends.filter(t => t === MarketTrend.DOWNTREND).length;
    const neutrals = allTrends.filter(t => t === MarketTrend.NEUTRAL).length;

    const total = allTrends.length;
    const maxConsensus = Math.max(uptrends, downtrends, neutrals);

    // Confidence based on consensus percentage
    const baseConfidence = (maxConsensus / total) * 100;

    // Bonus if BTC agrees with majority
    const majority = uptrends > downtrends ? MarketTrend.UPTREND : MarketTrend.DOWNTREND;
    const btcBonus = btcTrend === majority ? 10 : 0;

    return Math.min(100, Math.round(baseConfidence + btcBonus));
  }

  /**
   * Fetch kline/candlestick data from Bybit
   */
  private async fetchKlines(symbol: string, interval: string, limit: number = 200): Promise<KlineData[]> {
    try {
      const response = await axios.get(`${this.baseUrl}/v5/market/kline`, {
        params: {
          category: 'linear',
          symbol,
          interval,
          limit
        }
      });

      const data: any = response.data;
      if (data.retCode !== 0) {
        throw new Error(`Bybit API error: ${data.retMsg}`);
      }

      const klines: KlineData[] = data.result.list.map((k: any[]) => ({
        symbol,
        interval,
        openTime: parseInt(k[0]),
        open: k[1],
        high: k[2],
        low: k[3],
        close: k[4],
        volume: k[5],
        closeTime: parseInt(k[0]) + this.getIntervalMs(interval)
      }));

      // Reverse to get chronological order (Bybit returns newest first)
      return klines.reverse();
    } catch (error) {
      this.logger.error(`Error fetching klines for ${symbol}`, { error });
      throw error;
    }
  }

  /**
   * Calculate Simple Moving Average
   */
  private calculateSMA(data: number[], period: number): number {
    if (data.length < period) {
      throw new Error(`Not enough data points for SMA calculation. Need ${period}, have ${data.length}`);
    }

    const slice = data.slice(-period);
    const sum = slice.reduce((acc, val) => acc + val, 0);
    return sum / period;
  }

  /**
   * Convert interval string to milliseconds
   */
  private getIntervalMs(interval: string): number {
    const map: { [key: string]: number } = {
      '1': 60000,
      '3': 180000,
      '5': 300000,
      '15': 900000,
      '30': 1800000,
      '60': 3600000,
      '120': 7200000,
      '240': 14400000,
      '360': 21600000,
      '720': 43200000,
      'D': 86400000,
      'W': 604800000,
      'M': 2592000000
    };
    return map[interval] || 60000;
  }

  /**
   * Get last analysis result
   */
  public getLastAnalysis(): TrendAnalysisResult | null {
    return this.lastAnalysis;
  }

  /**
   * Get default trend result when analysis fails
   */
  private getDefaultTrendResult(): TrendAnalysisResult {
    return {
      trend: MarketTrend.NEUTRAL,
      confidence: 0,
      trendStrength: 0,
      btcTrend: MarketTrend.NEUTRAL,
      altcoinTrends: new Map(),
      analysis: {
        smaCrossover: MarketTrend.NEUTRAL,
        priceVsMA: MarketTrend.NEUTRAL,
        multiTimeframe: MarketTrend.NEUTRAL
      },
      timestamp: new Date()
    };
  }

  /**
   * Get dynamic portfolio percentage based on trend strength and trade direction
   *
   * Logic:
   * - Balanced market (|strength| < 0.3): Both directions get 10% (opportunities both ways)
   * - Strong uptrend (strength >= 0.3): Longs 10%, Shorts 5%
   * - Strong downtrend (strength <= -0.3): Shorts 10%, Longs 5%
   */
  public getDynamicPortfolioPercentage(
    tradeDirection: 'LONG' | 'SHORT',
    marketTrend?: MarketTrend
  ): number {
    const trendStrength = this.lastAnalysis?.trendStrength ?? 0;

    // Balanced/Choppy market: strength between -0.3 and +0.3
    // Both directions have opportunity, so use 10% for both
    if (Math.abs(trendStrength) < 0.3) {
      this.logger.debug('Balanced market detected, using 10% for both directions', {
        trendStrength: trendStrength.toFixed(2),
        direction: tradeDirection
      });
      return 10;
    }

    // Strong uptrend: strength >= 0.3
    if (trendStrength >= 0.3) {
      const percentage = tradeDirection === 'LONG' ? 10 : 5;
      this.logger.debug('Uptrend detected', {
        trendStrength: trendStrength.toFixed(2),
        direction: tradeDirection,
        percentage
      });
      return percentage;
    }

    // Strong downtrend: strength <= -0.3
    if (trendStrength <= -0.3) {
      const percentage = tradeDirection === 'SHORT' ? 10 : 5;
      this.logger.debug('Downtrend detected', {
        trendStrength: trendStrength.toFixed(2),
        direction: tradeDirection,
        percentage
      });
      return percentage;
    }

    // Fallback (should not reach here)
    return 10;
  }
}
