import type { ComputerModel, ModelContext, ModelDecision, Verification } from "../protocol.ts";

export class CascadeComputerModel implements ComputerModel {
  readonly name: string;
  private readonly primary: ComputerModel;
  private readonly secondary?: ComputerModel;
  private readonly confidenceThreshold: number;

  constructor(
    primary: ComputerModel,
    secondary?: ComputerModel,
    confidenceThreshold = 0.62,
  ) {
    this.primary = primary;
    this.secondary = secondary;
    this.confidenceThreshold = confidenceThreshold;
    this.name = secondary ? `${primary.name} -> ${secondary.name}` : primary.name;
  }

  async decide(context: ModelContext): Promise<ModelDecision> {
    try {
      const decision = await this.primary.decide(context);
      if (!this.secondary || decision.confidence >= this.confidenceThreshold) return decision;
      return await this.secondary.decide(context);
    } catch (error) {
      if (!this.secondary) throw error;
      return await this.secondary.decide(context);
    }
  }

  async verify(context: ModelContext): Promise<Verification> {
    try {
      const verification = await this.primary.verify(context);
      if (!this.secondary || verification.confidence >= this.confidenceThreshold) return verification;
      return await this.secondary.verify(context);
    } catch (error) {
      if (!this.secondary) throw error;
      return await this.secondary.verify(context);
    }
  }
}
