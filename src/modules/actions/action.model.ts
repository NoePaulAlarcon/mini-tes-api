import { Schema, model, Document } from 'mongoose';

export type ActionStatus = 'OPEN' | 'COMPLETED';

export interface IAction extends Document {
  title: string;
  status: ActionStatus;
  responsibleId?: string | null;
  dueDate?: Date | null;
  createdAt: Date;
}

const actionSchema = new Schema<IAction>(
  {
    title: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ['OPEN', 'COMPLETED'],
      default: 'OPEN',
      required: true,
    },
    responsibleId: {
      type: String,
      default: null,
    },
    dueDate: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  }
);

export const Action = model<IAction>('Action', actionSchema);
