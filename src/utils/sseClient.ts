// Singleton SSE Client to manage a single shared EventSource connection across the app
type SSEListener = (data: any) => void;

class SSEClientManager {
  private eventSource: EventSource | null = null;
  private listeners: Set<SSEListener> = new Set();
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private isConnected = false;

  constructor() {
    // Lazy connect when first listener is added
  }

  public subscribe(listener: SSEListener): () => void {
    this.listeners.add(listener);
    if (!this.eventSource) {
      this.connect();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.eventSource) {
        this.close();
      }
    };
  }

  private connect() {
    if (this.eventSource) {
      this.eventSource.close();
    }

    try {
      this.eventSource = new EventSource('/api/events');
      
      this.eventSource.onopen = () => {
        this.isConnected = true;
      };

      this.eventSource.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          this.listeners.forEach(listener => {
            try {
              listener(parsed);
            } catch (err) {
              // ignore listener errors
            }
          });
        } catch (e) {
          // ignore parse errors
        }
      };

      this.eventSource.onerror = () => {
        this.isConnected = false;
        this.eventSource?.close();
        this.eventSource = null;

        if (this.reconnectTimeout) {
          clearTimeout(this.reconnectTimeout);
        }
        this.reconnectTimeout = setTimeout(() => {
          if (this.listeners.size > 0) {
            this.connect();
          }
        }, 3000);
      };
    } catch (e) {
      this.isConnected = false;
    }
  }

  private close() {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    this.isConnected = false;
  }
}

export const sseManager = new SSEClientManager();
