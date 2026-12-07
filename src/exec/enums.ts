export enum ExecuteMode {
  Shell = 1,
  Direct = 2,
}

export enum ProcessState {
  Unknown = 0,
  Running = 1,
  Stopped = 2,
  Signaled = 3,
  Exited = 4,
}

export enum SchedulerPriority {
  Lowest = -2,
  Low = -1,
  Normal = 0,
  High = 1,
  Highest = 2,
}
