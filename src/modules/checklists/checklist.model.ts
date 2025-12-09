import { Schema, model, Document } from 'mongoose';

export type ChecklistStatus = 'COMPLETADA' | 'EN_PROCESO' | 'PENDIENTE';

export interface IChecklist extends Document {
  name: string;
  area: string;
  status: ChecklistStatus;
  createdAt: Date;
}

const checklistSchema = new Schema<IChecklist>(
  {
    name: { type: String, required: true, trim: true },
    area: { type: String, required: true, trim: true },
    status: {
      type: String,
      required: true,
      enum: ['COMPLETADA', 'EN_PROCESO', 'PENDIENTE'],
      default: 'PENDIENTE',
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  }
);

export const Checklist = model<IChecklist>('Checklist', checklistSchema);
