/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { 
  Activity, 
  Video, 
  VideoOff, 
  Settings, 
  AlertCircle, 
  Info,
  RefreshCw,
  BarChart3,
  Wifi,
  WifiOff,
  Clipboard,
  Users,
  Link as LinkIcon,
  Check,
  Mic,
  MicOff,
  Maximize
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { RealtimeGraph } from './components/RealtimeGraph';

interface Stats {
  bitrate: number;
  packetLoss: number;
  jitter: number;
  resolution: string;
  fps: number;
  latency: number;
}

interface LogEntry {
  timestamp: string;
  message: string;
  type: 'info' | 'warning' | 'error' | 'success';
}

type TestMode = 'internal' | 'remote';

interface RemoteVideoProps {
  id: string;
  stream: MediaStream;
  key?: string | number;
}

function RemoteVideo({ id, stream, onCopySolo, onDoubleClick }: RemoteVideoProps & { onCopySolo?: (id: string) => void, onDoubleClick?: (el: HTMLElement | null) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (videoRef.current && videoRef.current.srcObject !== stream) {
      videoRef.current.srcObject = stream;
    }
  }, [stream]);

  return (
    <div 
      ref={containerRef}
      onDoubleClick={() => onDoubleClick?.(containerRef.current)}
      className="relative aspect-video bg-black rounded-2xl overflow-hidden border border-white/10 group cursor-pointer"
    >
      <video 
        ref={videoRef}
        autoPlay 
        playsInline 
        className="w-full h-full object-cover"
      />
      <div className="absolute top-4 left-4 bg-black/60 backdrop-blur-md px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest border border-white/10">
        Đối Tác ({id})
      </div>
      <div className="absolute bottom-4 right-4 opacity-0 group-hover:opacity-100 transition-opacity">
        <Maximize className="w-4 h-4 text-white/50" />
      </div>
      {onCopySolo && (
        <button 
          onClick={(e) => { e.stopPropagation(); onCopySolo(id); }}
          className="absolute top-4 right-4 p-2 bg-black/60 backdrop-blur-md rounded-full border border-white/10 opacity-0 group-hover:opacity-100 transition-opacity hover:bg-accent hover:text-bg"
          title="Copy Solo Link (NDI View)"
        >
          <LinkIcon className="w-3 h-3" />
        </button>
      )}
    </div>
  );
}

function SoloVideo({ id, stream, onDoubleClick }: { id: string, stream: MediaStream, onDoubleClick?: (el: HTMLElement | null) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (videoRef.current && videoRef.current.srcObject !== stream) {
      videoRef.current.srcObject = stream;
    }
  }, [stream]);

  return (
    <video 
      ref={videoRef}
      autoPlay 
      playsInline 
      onDoubleClick={() => onDoubleClick?.(videoRef.current)}
      className="w-full h-full object-contain cursor-pointer"
    />
  );
}

export default function App() {
  const [isTesting, setIsTesting] = useState(false);
  const [testMode, setTestMode] = useState<TestMode>('internal');
  const [roomId, setRoomId] = useState<string>('');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>('');
  const [targetResolution, setTargetResolution] = useState<string>('1080p');
  const [targetBitrateMbps, setTargetBitrateMbps] = useState<number>(6);
  const [isSoloMode, setIsSoloMode] = useState(false);
  const [soloPeerId, setSoloPeerId] = useState<string | null>(null);
  const [isCopied, setIsCopied] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [peerStats, setPeerStats] = useState<Record<string, Stats>>({});
  
  const [remoteStreams, setRemoteStreams] = useState<{ id: string, stream: MediaStream }[]>([]);
  const [myPeerId, setMyPeerId] = useState<string>('');
  const peerConnections = useRef<Map<string, RTCPeerConnection>>(new Map());
  const peerPrevStats = useRef<Record<string, { bytes: number, timestamp: number }>>({});
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const localStream = useRef<MediaStream | null>(null);
  const statsInterval = useRef<number | null>(null);
  const ws = useRef<WebSocket | null>(null);

  const addLog = useCallback((message: string, type: LogEntry['type'] = 'info') => {
    const entry: LogEntry = {
      timestamp: new Date().toLocaleTimeString(),
      message,
      type,
    };
    setLogs(prev => [entry, ...prev].slice(0, 50));
  }, []);

  useEffect(() => {
    const getDevices = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const videoDevices = allDevices.filter(d => d.kind === 'videoinput');
        setDevices(videoDevices);
        if (videoDevices.length > 0) setSelectedDevice(videoDevices[0].deviceId);
        stream.getTracks().forEach(t => t.stop());
      } catch (err) {
        addLog('Không thể truy cập thiết bị camera', 'error');
      }
    };
    getDevices();

    // Auto-fill room ID from URL
    const params = new URLSearchParams(window.location.search);
    const room = params.get('room');
    const solo = params.get('solo');

    if (room) {
      setRoomId(room);
      setTestMode('remote');
      
      if (solo) {
        setIsSoloMode(true);
        setSoloPeerId(solo);
      }
    }
  }, [addLog]);

  // Auto-start if in solo mode
  useEffect(() => {
    if (isSoloMode && roomId && !isTesting) {
      startRemoteTest();
    }
  }, [isSoloMode, roomId]);

  const aggregatedStats = useMemo(() => {
    const peerIds = Object.keys(peerStats);
    if (peerIds.length === 0) {
      return {
        bitrate: 0,
        packetLoss: 0,
        jitter: 0,
        resolution: '0x0',
        fps: 0,
        latency: 0,
      };
    }

    const totalBitrate = peerIds.reduce((sum, id) => sum + (peerStats[id].bitrate || 0), 0);
    const avgPacketLoss = peerIds.reduce((sum, id) => sum + (peerStats[id].packetLoss || 0), 0) / peerIds.length;
    const avgJitter = peerIds.reduce((sum, id) => sum + (peerStats[id].jitter || 0), 0) / peerIds.length;
    const avgLatency = peerIds.reduce((sum, id) => sum + (peerStats[id].latency || 0), 0) / peerIds.length;
    
    // Find the peer with the highest resolution/fps to display
    let bestPeer = peerStats[peerIds[0]];
    for (const id of peerIds) {
      if (peerStats[id].fps > bestPeer.fps) {
        bestPeer = peerStats[id];
      }
    }

    return {
      bitrate: totalBitrate,
      packetLoss: avgPacketLoss,
      jitter: avgJitter,
      resolution: bestPeer.resolution,
      fps: bestPeer.fps,
      latency: avgLatency,
    };
  }, [peerStats]);

  const toggleMute = () => {
    if (localStream.current) {
      const audioTrack = localStream.current.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        setIsMuted(!audioTrack.enabled);
        addLog(audioTrack.enabled ? 'Đã bật Micro' : 'Đã tắt Micro', 'info');
      }
    }
  };

  const toggleFullScreen = (element: HTMLElement | null) => {
    if (!element) return;
    if (!document.fullscreenElement) {
      element.requestFullscreen().catch(err => {
        addLog(`Lỗi Fullscreen: ${err.message}`, 'error');
      });
    } else {
      document.exitFullscreen();
    }
  };

  const startStatsMonitoring = () => {
    if (statsInterval.current) return;

    statsInterval.current = window.setInterval(async () => {
      const newPeerStats: Record<string, Stats> = {};

      for (const [peerId, pc] of peerConnections.current.entries()) {
        const statsReport = await pc.getStats();
        let currentPeerStats: Stats = {
          bitrate: 0,
          packetLoss: 0,
          jitter: 0,
          resolution: '0x0',
          fps: 0,
          latency: 0,
        };

        statsReport.forEach(report => {
          if (report.type === 'inbound-rtp' && report.kind === 'video') {
            const bytes = report.bytesReceived;
            const now = report.timestamp;
            
            const prev = peerPrevStats.current[peerId] || { bytes: 0, timestamp: 0 };

            if (typeof bytes === 'number' && prev.timestamp > 0) {
              const deltaBytes = bytes - prev.bytes;
              const deltaTime = (now - prev.timestamp) / 1000;
              
              if (deltaTime > 0) {
                const bitrateMbps = (deltaBytes * 8) / (deltaTime * 1000 * 1000);
                currentPeerStats.bitrate = Math.max(0, bitrateMbps);
              }
            }
            
            if (typeof bytes === 'number') {
              peerPrevStats.current[peerId] = { bytes, timestamp: now };
            }

            const packetsLost = report.packetsLost || 0;
            const packetsReceived = report.packetsReceived || 1;
            currentPeerStats.packetLoss = (packetsLost / (packetsLost + packetsReceived)) * 100;
            currentPeerStats.jitter = (report.jitter || 0) * 1000;
            currentPeerStats.resolution = `${report.frameWidth || 0}x${report.frameHeight || 0}`;
            currentPeerStats.fps = report.framesPerSecond || 0;
          }
          
          if (report.type === 'candidate-pair' && report.state === 'succeeded') {
            currentPeerStats.latency = (report.currentRoundTripTime || 0) * 1000;
          }
        });

        newPeerStats[peerId] = currentPeerStats;
      }

      setPeerStats(newPeerStats);
    }, 1000);
  };

  const startRemoteTest = async () => {
    if (!roomId) {
      addLog('Vui lòng nhập ID Phòng để bắt đầu kiểm tra từ xa', 'warning');
      return;
    }

    try {
      if (!window.isSecureContext) {
        addLog('Lỗi: WebRTC yêu cầu kết nối HTTPS để truy cập Camera. Vui lòng kiểm tra lại URL của bạn.', 'error');
        return;
      }

      addLog(`Đang kết nối tới phòng: ${roomId}...`, 'info');
      
      const resMap: Record<string, { w: number, h: number }> = {
        '360p': { w: 640, h: 360 },
        '480p': { w: 854, h: 480 },
        '720p': { w: 1280, h: 720 },
        '1080p': { w: 1920, h: 1080 },
        '4K': { w: 3840, h: 2160 },
      };
      const selectedRes = resMap[targetResolution] || resMap['720p'];

      const stream = isSoloMode ? new MediaStream() : await navigator.mediaDevices.getUserMedia({
        video: { 
          deviceId: selectedDevice ? { exact: selectedDevice } : undefined,
          width: { ideal: selectedRes.w },
          height: { ideal: selectedRes.h }
        },
        audio: true
      });

      localStream.current = stream;
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      setIsTesting(true);

      const createPeerConnection = (peerId: string, isOffer: boolean) => {
        const stunServers = [
          { urls: 'stun:stun.trungdungmedia.com:3478' },
          { urls: 'stun:stun.vmixcall.com:3478' },
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
          { urls: 'stun:stun2.l.google.com:19302' },
          { urls: 'stun:stun.services.mozilla.com' }
        ];

        const iceServers = testMode === 'internal' 
          ? stunServers 
          : [
              {
                urls: [
                  "turn:turn.trungdungmedia.com:3478?transport=udp",
                  "turn:turn.trungdungmedia.com:3478?transport=tcp"
                ],
                username: "trungdungmedia",
                credential: "0902577267"
              },
              ...stunServers
            ];

        const pc = new RTCPeerConnection({ iceServers });

        pc.onicecandidate = (e) => {
          if (e.candidate) {
            ws.current?.send(JSON.stringify({ 
              type: 'signal', 
              to: peerId,
              data: { candidate: e.candidate } 
            }));
          }
        };

        pc.ontrack = (e) => {
          addLog(`Đã nhận được luồng từ peer ${peerId}`, 'success');
          setRemoteStreams(prev => {
            if (prev.find(s => s.id === peerId)) return prev;
            return [...prev, { id: peerId, stream: e.streams[0] }];
          });
          // Start monitoring stats for all connections
          startStatsMonitoring();
        };

        pc.oniceconnectionstatechange = () => {
          if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
            removePeer(peerId);
          }
        };

        if (isSoloMode) {
          // In solo mode, we only want to receive. 
          // Adding transceivers ensures we can receive even if we don't send anything.
          pc.addTransceiver('video', { direction: 'recvonly' });
          pc.addTransceiver('audio', { direction: 'recvonly' });
        } else if (localStream.current) {
          localStream.current.getTracks().forEach(track => {
            pc.addTrack(track, localStream.current!);
          });
        }

        peerConnections.current.set(peerId, pc);
        return pc;
      };

      const removePeer = (peerId: string) => {
        const pc = peerConnections.current.get(peerId);
        if (pc) {
          pc.close();
          peerConnections.current.delete(peerId);
        }
        setRemoteStreams(prev => prev.filter(s => s.id !== peerId));
      };

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws.current = new WebSocket(`${protocol}//${window.location.host}`);

      ws.current.onopen = () => {
        ws.current?.send(JSON.stringify({ type: 'join', room: roomId }));
        addLog('Đã kết nối tới máy chủ tín hiệu', 'success');
      };

      ws.current.onerror = (err) => {
        console.error('WebSocket Error:', err);
        addLog('Lỗi kết nối WebSocket. Kiểm tra cấu hình Reverse Proxy (Nginx).', 'error');
      };

      ws.current.onclose = (e) => {
        addLog(`Mất kết nối máy chủ tín hiệu: ${e.reason || 'Không rõ nguyên nhân'}`, 'warning');
        if (isTesting) stopTest();
      };

      ws.current.onmessage = async (e) => {
        const msg = JSON.parse(e.data);
        
        if (msg.type === 'room-info') {
          setMyPeerId(msg.yourId);
          addLog(`ID của bạn: ${msg.yourId}. Đang kết nối tới ${msg.peers.length} người khác...`, 'info');
          // For each existing peer, we initiate the call (offer)
          for (const peerId of msg.peers) {
            const pc = createPeerConnection(peerId, true);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            ws.current?.send(JSON.stringify({ 
              type: 'signal', 
              to: peerId, 
              data: { sdp: pc.localDescription } 
            }));
          }
        }

        if (msg.type === 'peer-joined') {
          addLog(`Người mới tham gia: ${msg.peerId}`, 'info');
          // We wait for them to send an offer, or we can send one. 
          // Usually the newcomer receives offers from everyone else in this simple mesh.
          // Or the newcomer sends offers to everyone. Let's have the newcomer send offers.
          // Wait, in my server logic, the newcomer gets room-info and sends offers.
          // So the existing peers just wait for an offer.
        }

        if (msg.type === 'peer-left') {
          addLog(`Người đã rời đi: ${msg.peerId}`, 'warning');
          removePeer(msg.peerId);
        }

        if (msg.type === 'signal') {
          const peerId = msg.from;
          let pc = peerConnections.current.get(peerId);
          
          if (!pc) {
            pc = createPeerConnection(peerId, false);
          }

          if (msg.data.sdp) {
            await pc.setRemoteDescription(new RTCSessionDescription(msg.data.sdp));
            if (msg.data.sdp.type === 'offer') {
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              ws.current?.send(JSON.stringify({ 
                type: 'signal', 
                to: peerId, 
                data: { sdp: pc.localDescription } 
              }));
            }
          } else if (msg.data.candidate) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(msg.data.candidate));
            } catch (e) {
              console.error("Lỗi thêm ICE candidate", e);
            }
          }
        }
      };

    } catch (err) {
      addLog(`Lỗi kết nối từ xa: ${(err as Error).message}`, 'error');
      stopTest();
    }
  };

  const stopTest = () => {
    setIsTesting(false);
    if (statsInterval.current) clearInterval(statsInterval.current);
    
    peerConnections.current.forEach(pc => pc.close());
    peerConnections.current.clear();
    
    if (localStream.current) localStream.current.getTracks().forEach(t => t.stop());
    if (ws.current) ws.current.close();
    
    localStream.current = null;
    ws.current = null;
    setRemoteStreams([]);
    setPeerStats({});
    peerPrevStats.current = {};
    setMyPeerId('');
  };

  const copyLogs = () => {
    const text = logs.map(l => `[${l.timestamp}] ${l.message}`).join('\n');
    navigator.clipboard.writeText(text);
    addLog('Đã sao chép nhật ký vào bộ nhớ tạm', 'success');
  };

  const copyRoomLink = () => {
    const url = `${window.location.origin}${window.location.pathname}?room=${roomId}`;
    navigator.clipboard.writeText(url);
    addLog('Đã sao chép link mời tham gia phòng', 'success');
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };

  const copySoloLink = (peerId: string) => {
    const url = `${window.location.origin}${window.location.pathname}?room=${roomId}&solo=${peerId}`;
    navigator.clipboard.writeText(url);
    addLog(`Đã sao chép Solo Link cho ${peerId}`, 'success');
  };

  if (isSoloMode) {
    const soloStream = remoteStreams.find(s => s.id === soloPeerId)?.stream;
    
    return (
      <div className="fixed inset-0 bg-black flex items-center justify-center">
        {soloStream ? (
          <SoloVideo id={soloPeerId!} stream={soloStream} onDoubleClick={toggleFullScreen} />
        ) : (
          <div className="flex flex-col items-center gap-4">
            <div className="w-12 h-12 border-4 border-accent border-t-transparent rounded-full animate-spin" />
            <div className="text-slate-500 font-mono text-sm animate-pulse">
              Đang chờ luồng video từ {soloPeerId}...
            </div>
          </div>
        )}
        <div className="absolute top-4 left-4 bg-black/60 backdrop-blur-md text-[10px] text-accent font-bold font-mono px-3 py-1 rounded-full border border-white/10 uppercase tracking-widest">
          NDI VIEW: {soloPeerId}
        </div>
        <button 
          onClick={() => window.location.href = window.location.pathname + `?room=${roomId}`}
          className="absolute bottom-4 right-4 text-[10px] text-slate-500 hover:text-white transition-colors uppercase font-bold tracking-widest"
        >
          Quay lại phòng
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen p-4 md:p-8 max-w-7xl mx-auto flex flex-col gap-8">
      {/* Header */}
      <header className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Activity className="w-6 h-6 text-accent" />
            <h1 className="text-3xl font-bold tracking-tight text-white uppercase">CẦU TRUYỀN HÌNH UDP</h1>
          </div>
          <p className="text-slate-400 text-sm">Hệ thống họp trực tuyến đa điểm chất lượng cao</p>
        </div>

        <div className="flex flex-wrap items-center gap-3 bg-card p-2 rounded-lg border border-white/5">
          {/* Mode Toggle */}
          <div className="flex bg-slate-800 p-1 rounded-md">
            <button 
              onClick={() => setTestMode('internal')}
              disabled={isTesting}
              className={`px-3 py-1 text-xs font-bold rounded flex items-center gap-2 transition-all ${testMode === 'internal' ? 'bg-accent text-bg' : 'text-slate-400 hover:text-white'}`}
            >
              <RefreshCw className="w-3 h-3" />
              Nội Bộ
            </button>
            <button 
              onClick={() => setTestMode('remote')}
              disabled={isTesting}
              className={`px-3 py-1 text-xs font-bold rounded flex items-center gap-2 transition-all ${testMode === 'remote' ? 'bg-accent text-bg' : 'text-slate-400 hover:text-white'}`}
            >
              <Users className="w-3 h-3" />
              Từ Xa
            </button>
          </div>

          <div className="h-6 w-[1px] bg-white/10" />

          <div className="flex items-center gap-2 px-2">
            <Settings className="w-4 h-4 text-slate-500" />
            <select 
              value={selectedDevice}
              onChange={(e) => setSelectedDevice(e.target.value)}
              disabled={isTesting}
              className="bg-transparent text-sm font-medium outline-none cursor-pointer disabled:opacity-50 max-w-[120px] truncate"
            >
              {devices.map(d => (
                <option key={d.deviceId} value={d.deviceId} className="bg-slate-800">
                  {d.label || `Camera ${d.deviceId.slice(0, 5)}`}
                </option>
              ))}
            </select>
          </div>
          
          <div className="h-6 w-[1px] bg-white/10 hidden sm:block" />
          
          <div className="flex items-center gap-2 px-2">
            <span className="text-[10px] font-bold text-slate-500 uppercase">Độ phân giải</span>
            <select 
              value={targetResolution}
              onChange={(e) => setTargetResolution(e.target.value)}
              disabled={isTesting}
              className="bg-transparent text-sm font-medium outline-none cursor-pointer disabled:opacity-50"
            >
              <option value="360p" className="bg-slate-800">360p</option>
              <option value="480p" className="bg-slate-800">480p</option>
              <option value="720p" className="bg-slate-800">720p</option>
              <option value="1080p" className="bg-slate-800">1080p</option>
              <option value="4K" className="bg-slate-800">4K</option>
            </select>
          </div>

          <div className="h-6 w-[1px] bg-white/10 hidden sm:block" />

          <div className="flex items-center gap-2 px-2">
            <span className="text-[10px] font-bold text-slate-500 uppercase">Mbps mục tiêu</span>
            <input 
              type="number"
              step="0.1"
              min="0.1"
              max="100"
              value={targetBitrateMbps}
              onChange={(e) => setTargetBitrateMbps(parseFloat(e.target.value))}
              disabled={isTesting}
              className="bg-transparent text-sm font-medium outline-none w-12 text-center disabled:opacity-50"
            />
          </div>

          <div className="h-6 w-[1px] bg-white/10 hidden sm:block" />

          <button
            onClick={() => {
              setTargetResolution('720p');
              setTargetBitrateMbps(4);
              addLog('Đã áp dụng cấu hình tiêu chuẩn vMix Call (720p @ 4Mbps)', 'info');
            }}
            disabled={isTesting}
            className="px-3 py-1 bg-blue-500/20 text-blue-400 border border-blue-500/30 rounded text-[10px] font-bold uppercase hover:bg-blue-500/30 transition-colors disabled:opacity-50"
          >
            vMix Preset
          </button>

          <div className="h-6 w-[1px] bg-white/10" />
          
          <button
            onClick={toggleMute}
            disabled={!isTesting}
            className={`p-2 rounded-md transition-all ${
              isMuted ? 'bg-error/20 text-error' : 'bg-white/5 text-slate-400 hover:bg-white/10'
            }`}
            title={isMuted ? 'Bật Micro' : 'Tắt Micro'}
          >
            {isMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>

          <button
            onClick={isTesting ? stopTest : startRemoteTest}
            className={`flex items-center gap-2 px-6 py-2 rounded-md font-bold transition-all ${
              isTesting 
                ? 'bg-error/20 text-error hover:bg-error/30' 
                : 'bg-accent text-bg hover:bg-accent/90'
            }`}
          >
            {isTesting ? <VideoOff className="w-4 h-4" /> : <Video className="w-4 h-4" />}
            {isTesting ? 'Dừng' : 'Vào Phòng'}
          </button>
        </div>
      </header>

      {/* Remote Config Bar */}
      {(testMode === 'remote' || testMode === 'internal') && (
        <motion.div 
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-accent/10 border border-accent/20 p-4 rounded-xl flex flex-col md:flex-row items-center justify-between gap-4"
        >
          <div className="flex items-center gap-4 flex-1 w-full">
            <div className="flex-1">
              <label className="text-[10px] font-bold text-accent uppercase tracking-widest block mb-1">tạo ID Phòng của bạn</label>
              <div className="flex gap-2">
                <input 
                  type="text"
                  placeholder="Nhập ID phòng (ví dụ: vmix-studio-1)"
                  value={roomId}
                  onChange={(e) => setRoomId(e.target.value)}
                  disabled={isTesting}
                  className="bg-bg/50 border border-white/10 rounded px-3 py-2 text-sm w-full outline-none focus:border-accent transition-colors"
                />
                <button 
                  onClick={copyRoomLink}
                  disabled={!roomId}
                  className={`p-2 rounded border transition-colors disabled:opacity-50 ${
                    isCopied 
                      ? 'bg-success/20 border-success text-success' 
                      : 'bg-white/5 hover:bg-white/10 border-white/10'
                  }`}
                  title="Sao chép link mời"
                >
                  {isCopied ? <Check className="w-4 h-4" /> : <LinkIcon className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>
          <div className="text-xs text-slate-400 max-w-xs">
            <p>{testMode === 'internal' ? 'Chế độ Mạng Nội Bộ: Ưu tiên kết nối trực tiếp LAN.' : 'Chia sẻ ID này để mời đối tác'}</p>
          </div>
        </motion.div>
      )}

      {/* Main Content */}
      <main className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left: Video Feeds */}
        <div className="lg:col-span-2 space-y-6">
          <div className={`grid gap-4 ${
            (remoteStreams.length + 1) <= 1 ? 'grid-cols-1' :
            (remoteStreams.length + 1) <= 2 ? 'grid-cols-1 md:grid-cols-2' :
            (remoteStreams.length + 1) <= 4 ? 'grid-cols-2' :
            'grid-cols-2 md:grid-cols-3'
          }`}>
            <div 
              onDoubleClick={(e) => toggleFullScreen(e.currentTarget)}
              className="relative aspect-video bg-black rounded-2xl overflow-hidden border border-white/10 group cursor-pointer"
            >
              <video 
                ref={localVideoRef} 
                autoPlay 
                muted 
                playsInline 
                className="w-full h-full object-cover"
              />
              <div className="absolute top-4 left-4 bg-black/60 backdrop-blur-md px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest border border-white/10">
                Bạn {myPeerId && `(${myPeerId})`}
              </div>
              <div className="absolute bottom-4 right-4 opacity-0 group-hover:opacity-100 transition-opacity">
                <Maximize className="w-4 h-4 text-white/50" />
              </div>
              {!isTesting && (
                <div className="absolute inset-0 flex items-center justify-center bg-slate-900/80">
                  <VideoOff className="w-12 h-12 text-slate-700" />
                </div>
              )}
            </div>

            {remoteStreams.map((peer) => (
              <RemoteVideo 
                key={peer.id} 
                id={peer.id} 
                stream={peer.stream} 
                onCopySolo={copySoloLink} 
                onDoubleClick={toggleFullScreen}
              />
            ))}
          </div>

          {/* Graphs */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <RealtimeGraph 
              label="Bitrate" 
              data={aggregatedStats.bitrate} 
              unit="Mbps" 
              max={100} 
              color="#38bdf8" 
            />
            <RealtimeGraph 
              label="Mất Gói Tin" 
              data={aggregatedStats.packetLoss} 
              unit="%" 
              max={5} 
              color="#ef4444" 
            />
            <RealtimeGraph 
              label="Jitter" 
              data={aggregatedStats.jitter} 
              unit="ms" 
              max={100} 
              color="#eab308" 
            />
          </div>

          {/* Detailed Stats Grid */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 bg-card/50 p-6 rounded-2xl border border-white/5">
            <div className="space-y-1">
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Độ Phân Giải</p>
              <p className="text-lg font-mono font-medium text-white">{aggregatedStats.resolution}</p>
            </div>
            <div className="space-y-1">
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Tốc Độ Khung Hình</p>
              <p className="text-lg font-mono font-medium text-white">{aggregatedStats.fps} FPS</p>
            </div>
            <div className="space-y-1">
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Độ Trễ RTT</p>
              <p className="text-lg font-mono font-medium text-white">{aggregatedStats.latency.toFixed(1)} ms</p>
            </div>
            <div className="space-y-1">
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Trạng Thái</p>
              <div className="flex items-center gap-2">
                <div className={`w-2 h-2 rounded-full ${isTesting ? 'bg-success animate-pulse' : 'bg-slate-600'}`} />
                <p className="text-lg font-mono font-medium text-white">{isTesting ? 'Hoạt Động' : 'Chờ'}</p>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Sidebar */}
        <div className="space-y-6">
          {/* Logs */}
          <section className="bg-card rounded-2xl border border-white/5 overflow-hidden flex flex-col h-[500px]">
            <div className="p-4 border-bottom border-white/5 flex justify-between items-center bg-white/5">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-slate-400" />
                <h2 className="text-xs font-bold uppercase tracking-widest">Nhật Ký Sự Kiện</h2>
              </div>
              <button 
                onClick={copyLogs}
                className="p-1.5 hover:bg-white/10 rounded-md transition-colors text-slate-400"
                title="Sao chép nhật ký"
              >
                <Clipboard className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 font-mono text-[11px] space-y-2">
              <AnimatePresence initial={false}>
                {logs.length === 0 ? (
                  <p className="text-slate-600 italic">Chưa có sự kiện nào được ghi lại...</p>
                ) : (
                  logs.map((log, i) => (
                    <motion.div 
                      key={i}
                      initial={{ opacity: 0, x: -10 }}
                      animate={{ opacity: 1, x: 0 }}
                      className="flex gap-2"
                    >
                      <span className="text-slate-600 shrink-0">[{log.timestamp}]</span>
                      <span className={
                        log.type === 'error' ? 'text-error' :
                        log.type === 'warning' ? 'text-warning' :
                        log.type === 'success' ? 'text-success' :
                        'text-slate-300'
                      }>
                        {log.message}
                      </span>
                    </motion.div>
                  ))
                )}
              </AnimatePresence>
            </div>
          </section>
        </div>
      </main>

      {/* Footer */}
      <footer className="mt-auto pt-8 border-t border-white/5 text-center">
        <p className="text-xs text-slate-600 font-mono">
          ứng dụng được phát triển bởi TRUNG DŨNG MEDIA &copy; {new Date().getFullYear()} .
        </p>
      </footer>
    </div>
  );
}
