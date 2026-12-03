import React, { useEffect, useLayoutEffect, useState, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { useChatStore } from '../store/chatStore';
import { useProjectStore } from '../store/projectStore';
import { apiFetch } from '../utils/api';
import { getMessageDate, getCalendarDayKey, formatChatDateLabel, formatMessageTime } from '../utils/dateUtils';
import SafeEmojiPicker from '../components/SafeEmojiPicker';
import SafeErrorBoundary from '../components/SafeErrorBoundary';
import { Loader2, Plus, Users, Send as SendIcon, Settings, Check, LogOut, CheckCheck, MapPin, Briefcase, Star, Search, Shield, Info, Reply, X, User as UserIcon, Building2, Pencil, Trash2, Camera, Smile, Image as ImageIcon, Video as VideoIcon, Clock, Copy, MessageSquare, MoreVertical, BarChart3, RefreshCcw, UserCircle, ChevronDown, Download } from 'lucide-react';
import TeamModal from '../components/TeamModal';
import ActiveMembersModal from '../components/ActiveMembersModal';
import { useVoiceCallStore } from '../store/voiceCallStore';
import VoiceCallButton from '../components/voice/VoiceCallButton';
import VideoCallButton from '../components/voice/VideoCallButton';
import ImageZoomModal, { downloadMediaFile } from '../components/ImageZoomModal';
import CallRecordBubble from '../components/voice/CallRecordBubble';
import EyeGuardMonitor from '../components/biometrics/EyeGuardMonitor';
import AntiSnatchLockModal from '../components/biometrics/AntiSnatchLockModal';
import FaceEnrollModal from '../components/biometrics/FaceEnrollModal';
import BiometricSettingsModal from '../components/biometrics/BiometricSettingsModal';
import { Flame, Film, Heart, Eye as EyeIcon, ShieldAlert, Sparkles, Volume2, VolumeX, Lock, KeyRound } from 'lucide-react';

const YoutubeIcon = ({ size = 20, color = 'currentColor', style = {} }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={style}>
        <path d="M22.54 6.42a2.78 2.78 0 0 0-1.94-2C18.88 4 12 4 12 4s-6.88 0-8.6.46a2.78 2.78 0 0 0-1.94 2A29 29 0 0 0 1 11.75a29 29 0 0 0 .46 5.33A2.78 2.78 0 0 0 3.4 19c1.72.46 8.6.46 8.6.46s6.88 0 8.6-.46a2.78 2.78 0 0 0 1.94-2 29 29 0 0 0 .46-5.25 29 29 0 0 0-.46-5.33z"></path>
        <polygon points="9.75 15.02 15.5 11.75 9.75 8.48 9.75 15.02" fill={color}></polygon>
    </svg>
);
import VirtualTouchModal from '../components/couple/VirtualTouchModal';
import WatchTogetherModal from '../components/couple/WatchTogetherModal';
import CoupleVaultModal from '../components/couple/CoupleVaultModal';
import CoupleWatermark from '../components/couple/CoupleWatermark';
import ViewOnceModal from '../components/couple/ViewOnceModal';
import DeviceKeySyncModal from '../components/DeviceKeySyncModal';

const playNotificationSound = () => {
    try {
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const oscillator = audioCtx.createOscillator();
        const gainNode = audioCtx.createGain();
        oscillator.connect(gainNode);
        gainNode.connect(audioCtx.destination);
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(800, audioCtx.currentTime);
        gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
        oscillator.start();
        oscillator.stop(audioCtx.currentTime + 0.15);
    } catch (e) {
        console.error(e);
    }
};

const renderMessageContent = (content) => {
    if (!content) return null;
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const parts = content.split(urlRegex);
    return parts.map((part, i) => {
        if (part.match(urlRegex)) {
            return (
                <a key={i} href={part} target="_blank" rel="noopener noreferrer" style={{ color: '#60A5FA', textDecoration: 'underline', wordBreak: 'break-all', overflowWrap: 'anywhere' }} onClick={(e) => e.stopPropagation()}>
                    {part}
                </a>
            );
        }
        return <React.Fragment key={i}>{part}</React.Fragment>;
    });
};


const formatLastSeen = (dateInput, isShort = false) => {
    if (!dateInput) return 'Offline';
    const date = new Date(dateInput);
    if (isNaN(date.getTime())) return 'Offline';
    const now = new Date();
    const diffMs = now - date;
    const diffMin = Math.max(0, Math.floor(diffMs / 60000));
    const diffHrs = Math.floor(diffMin / 60);
    
    // Check if dates match by year, month, and date
    const checkDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diffDays = Math.round((today - checkDate) / (1000 * 60 * 60 * 24)); 
    
    if (diffMin < 1) return isShort ? `just now` : `Last seen just now`;
    if (diffMin < 60) return isShort ? `${diffMin}m ago` : `Last seen ${diffMin} min ago`;
    if (diffDays === 0) return isShort ? `today ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : `last seen today at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    if (diffDays === 1) return isShort ? `yesterday ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : `last seen yesterday at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    
    const dateOptions = { day: 'numeric', month: 'short' };
    const dateStr = date.toLocaleDateString('en-GB', dateOptions);
    return isShort ? `${dateStr}` : `last seen on ${dateStr} at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

const ChatApp = () => {
  const { user, logout, socket, onlineUsers, lastSeenMap } = useAuthStore();
  const { messages, isMessagesLoading, isMoreMessagesLoading, getProjectMessages, syncMissedMessages, sendProjectMessage, addMessage, clearProjectChat, clearMessagesLocally, updateMessage, deleteMessageLocally, updateMessageStatus, updateProjectMessagesStatus, setActiveRecipientId, recoverMessagesAction } = useChatStore();
  const initVoiceListeners = useVoiceCallStore(s => s.initListeners);
  const removeVoiceListeners = useVoiceCallStore(s => s.removeListeners);
  const { projects, fetchProjects } = useProjectStore();
  const navigate = useNavigate();
  const { projectId } = useParams();
  const [showTeamModal, setShowTeamModal] = useState(false);
  const [showActivityModal, setShowActivityModal] = useState(false);
  const [replyingTo, setReplyingTo] = useState(null);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showImageLightbox, setShowImageLightbox] = useState(null);
  const [showVideoLightbox, setShowVideoLightbox] = useState(null);
  const [pendingImage, setPendingImage] = useState(null);
  const [pendingVideo, setPendingVideo] = useState(null);
  const [videoInfo, setVideoInfo] = useState(null);
  const [showSearchInput, setShowSearchInput] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 1024);
  const [editingMessage, setEditingMessage] = useState(null);
  const [typingUsers, setTypingUsers] = useState(new Map());
  const [reactionMsgId, setReactionMsgId] = useState(null);
  const [activeMenuMsgId, setActiveMenuMsgId] = useState(null);
  const [timeTicker, setTimeTicker] = useState(Date.now());
  const [showExitModal, setShowExitModal] = useState(false);
  const [inputText, setInputText] = useState('');
  const activeMenuRef = useRef(null);
  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const isScrolledUpRef = useRef(false);
  const isNearBottomRef = useRef(true);
  const hasInitialScrolledRef = useRef(false);
  const shouldForceScrollBottomRef = useRef(false);
  const prevLastMsgKeyRef = useRef(null);
  const prevMsgCountRef = useRef(0);
  const hasMoreHistoryRef = useRef(true);
  const [stickyDateLabel, setStickyDateLabel] = useState('');
  const [showStickyDate, setShowStickyDate] = useState(false);
  const [showScrollArrow, setShowScrollArrow] = useState(false);
  const [unreadScrollCount, setUnreadScrollCount] = useState(0);
  const fileInputRef = useRef(null);
  const videoInputRef = useRef(null);
  const pressTimer = useRef(null);
  const isTypingRef = useRef(false);
  const typingTimeoutRef = useRef(null);
  const textareaRef = useRef(null);
  
  const [isSending, setIsSending] = useState(false);
  const [aiStatus, setAiStatus] = useState(null);
  const [showBioEnroll, setShowBioEnroll] = useState(false);
  const [showBioSettings, setShowBioSettings] = useState(false);
  const [showKeySyncModal, setShowKeySyncModal] = useState(false);
  const { faceProfile, fetchFaceProfile } = useAuthStore();

  // ─── SECRET COUPLE FEATURES STATE ───
  const [showVirtualTouch, setShowVirtualTouch] = useState(false);
  const [showWatchTogether, setShowWatchTogether] = useState(false);
  const [showCoupleVault, setShowCoupleVault] = useState(false);
  const [viewOnceActiveMsg, setViewOnceActiveMsg] = useState(null);
  const [selfDestructTimer, setSelfDestructTimer] = useState(0); // 0, 10, 60, 3600, 86400
  const [isViewOnceMedia, setIsViewOnceMedia] = useState(false);
  const [isWhisperMode, setIsWhisperMode] = useState(false);
  const [showBurnTimerModal, setShowBurnTimerModal] = useState(false);

  // Client-side self-destruct countdown check
  useEffect(() => {
    const checkExpiredMessages = () => {
      const now = new Date();
      messages.forEach(msg => {
        if (msg.expiresAt && new Date(msg.expiresAt) <= now) {
          deleteMessageLocally(msg._id);
          if (socket && projectId) {
            socket.emit('message:self_destruct', { messageId: msg._id, projectId });
          }
        }
      });
    };
    const interval = setInterval(checkExpiredMessages, 1000);
    return () => clearInterval(interval);
  }, [messages, socket, projectId, deleteMessageLocally]);

  useEffect(() => {
    fetchFaceProfile();
  }, [fetchFaceProfile]);

  useEffect(() => {
    if (user && faceProfile && !faceProfile.isConfigured) {
      const promptKey = `bioguard_auto_prompt_${user._id}`;
      if (!sessionStorage.getItem(promptKey)) {
        sessionStorage.setItem(promptKey, 'true');
        setShowBioEnroll(true);
      }
    }
  }, [user, faceProfile]);

  // Auto-redirect to first project if user navigates to /chat directly
  useEffect(() => {
    if (!projectId && projects && projects.length > 0) {
      navigate(`/chat/${projects[0]._id}`, { replace: true });
    }
  }, [projectId, projects, navigate]);

  const handleRecoverMessages = async () => {
      try {
          setRecoveryState('Recovering recent messages...');
          const count = await recoverMessagesAction(projectId, 100);
          setRecoveryState(count > 0 ? `Chat synchronized — ${count} messages recovered` : 'No missing messages found');
          setTimeout(() => setRecoveryState(null), 3000);
      } catch (err) {
          setRecoveryState('Failed to recover messages');
          setTimeout(() => setRecoveryState(null), 3000);
      }
  };

  const currentProject = projects.find(p => p._id === projectId);

  const [permission, setPermission] = useState(window.Notification?.permission);

  const getCallTarget = () => {
      if (!currentProject || !user) return null;
      const otherMembers = [currentProject.admin, ...(currentProject.collaborators || [])].filter(m => {
          if (!m) return false;
          const mId = m._id ? m._id.toString() : m.toString();
          const uId = user._id ? user._id.toString() : user.toString();
          return String(mId) !== String(uId);
      });
      if (otherMembers.length > 0) return otherMembers[0];

      // Deep fallback: grab from messages array
      if (messages && messages.length > 0) {
          const otherMsg = messages.find(msg => {
              if (!msg || !msg.sender) return false;
              const sId = msg.sender._id ? msg.sender._id.toString() : msg.sender.toString();
              const uId = user._id ? user._id.toString() : user.toString();
              return String(sId) !== String(uId);
          });
          if (otherMsg) return otherMsg.sender;
      }
      return null;
  };

  const callTarget = getCallTarget();
  const targetIdStr = callTarget ? (callTarget._id ? callTarget._id.toString() : callTarget.toString()) : null;

  useEffect(() => {
      if (targetIdStr) {
          setActiveRecipientId(targetIdStr);
      }
  }, [targetIdStr, setActiveRecipientId]);

  useEffect(() => {
     if (currentProject && currentProject.screenshotProtectionEnabled) {
         const handleKeyDown = (e) => {
             if (e.key === 'PrintScreen' || (e.ctrlKey && e.key === 'p') || (e.metaKey && e.shiftKey && (e.key === 's' || e.key === '3' || e.key === '4' || e.key === '5'))) {
                e.preventDefault();
                document.body.style.filter = 'blur(15px)';
                setTimeout(() => document.body.style.filter = 'none', 3000);
             }
         };
         
         const handleContextMenu = (e) => e.preventDefault();
         const handleVisibilityChange = () => {
             if (document.hidden) {
                 document.body.style.filter = 'blur(15px)';
             } else {
                 document.body.style.filter = 'none';
             }
         };
         
         window.addEventListener('keydown', handleKeyDown);
         window.addEventListener('contextmenu', handleContextMenu);
         document.addEventListener('visibilitychange', handleVisibilityChange);
         
         document.body.style.userSelect = 'none';
         document.body.style.WebkitUserSelect = 'none';

         return () => {
             window.removeEventListener('keydown', handleKeyDown);
             window.removeEventListener('contextmenu', handleContextMenu);
             document.removeEventListener('visibilitychange', handleVisibilityChange);
             document.body.style.filter = 'none';
             document.body.style.userSelect = 'auto';
             document.body.style.WebkitUserSelect = 'auto';
         }
     }
  }, [currentProject?.screenshotProtectionEnabled]);

  useEffect(() => {
      // Explicitly check presence on load/reconnect to fix any missed socket broadcasts
      if (socket && targetIdStr) {
          socket.emit("check_presence", targetIdStr);
      }
  }, [socket, targetIdStr]);

  useEffect(() => {
      if (socket) {
          initVoiceListeners();
          return () => removeVoiceListeners();
      }
  }, [socket, initVoiceListeners, removeVoiceListeners]);

  useEffect(() => {
     if (activeMenuMsgId && activeMenuRef.current) {
        const menu = activeMenuRef.current;
        const bubble = document.getElementById(`msg-bubble-${activeMenuMsgId}`);
        if (!bubble || !menu) return;

        const bubbleRect = bubble.getBoundingClientRect();
        const menuRect = menu.getBoundingClientRect();
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.visualViewport ? window.visualViewport.height : window.innerHeight;
        
        const isMine = bubble.dataset.ismine === 'true';

        let menuTop = bubbleRect.bottom + 4;
        let menuLeft = isMine ? bubbleRect.right - menuRect.width : bubbleRect.left;

        const chatInput = document.querySelector('.chat-input-wrapper');
        const inputTop = chatInput ? chatInput.getBoundingClientRect().top : viewportHeight;
        
        let spaceBelow = inputTop - bubbleRect.bottom;
        let spaceAbove = bubbleRect.top;

        if (menuTop + menuRect.height > inputTop) {
            if (spaceAbove > menuRect.height + 4) {
                menuTop = bubbleRect.top - menuRect.height - 4;
            } else {
                menuTop = Math.max(0, inputTop - menuRect.height - 4);
            }
        }
        
        if (menuTop < 4) menuTop = 4;
        if (menuLeft < 4) menuLeft = 4;
        if (menuLeft + menuRect.width > viewportWidth - 4) {
           menuLeft = viewportWidth - menuRect.width - 4;
        }

        requestAnimationFrame(() => {
            menu.style.top = `${menuTop}px`;
            menu.style.left = `${menuLeft}px`;
            menu.style.opacity = '1';
            menu.style.visibility = 'visible';
            menu.style.transform = 'scale(1)';
        });
     }
  }, [activeMenuMsgId]);

  useEffect(() => {
      if (!isMobile) return;
      
      window.history.pushState(null, null, window.location.href);
      
      const handlePopState = (e) => {
          setShowExitModal(true);
          window.history.pushState(null, null, window.location.href);
      };
      
      window.addEventListener('popstate', handlePopState);
      return () => window.removeEventListener('popstate', handlePopState);
  }, [isMobile]);

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth <= 1024);
    window.addEventListener('resize', handleResize);
    if (window.Notification?.permission === 'granted') {
        import('../utils/pushService').then(({ subscribeToPushNotifications }) => {
            subscribeToPushNotifications();
        });
    }
    const handleVisibilityChange = () => {
        if (document.visibilityState === 'visible' && socket && projectId && user) {
            // Aggressive Resume Cycle to bypass zombie mobile sockets
            if (socket.connected) {
                // Background delta sync triggered dynamically
                syncMissedMessages(projectId);
                useChatStore.getState().flushPendingMessages(socket);
                socket.emit("project_messages_seen", { projectId, userId: user._id });
            } else {
                console.warn("[Lifecycle] Visibility resumed but socket dead, attempting reconnect");
                socket.connect();
            }
        }
    };
    
    const handleOnline = () => {
        if (socket && projectId) {
            if (socket.disconnected) socket.connect();
            else {
                syncMissedMessages(projectId);
                useChatStore.getState().flushPendingMessages(socket);
            }
        }
    };
    
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleVisibilityChange);
    window.addEventListener('online', handleOnline);

    return () => {
        window.removeEventListener('resize', handleResize);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        window.removeEventListener('focus', handleVisibilityChange);
        window.removeEventListener('online', handleOnline);
    }
  }, [socket, projectId, user]);

  useEffect(() => {
    // Reset scroll & pagination state cleanly when switching chats
    hasInitialScrolledRef.current = false;
    shouldForceScrollBottomRef.current = false;
    isNearBottomRef.current = true;
    isScrolledUpRef.current = false;
    prevLastMsgKeyRef.current = null;
    prevMsgCountRef.current = 0;
    hasMoreHistoryRef.current = true;
    setShowScrollArrow(false);
    setUnreadScrollCount(0);
    setStickyDateLabel('');
    setShowStickyDate(false);
  }, [projectId]);

  const updateStickyDate = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const dividers = container.querySelectorAll('.chat-date-divider');
    if (!dividers || dividers.length === 0) {
      setShowStickyDate(false);
      return;
    }

    const containerTop = container.getBoundingClientRect().top;
    let currentDivider = null;
    let currentDividerOffset = -Infinity;

    for (let i = 0; i < dividers.length; i++) {
      const div = dividers[i];
      const rectTop = div.getBoundingClientRect().top - containerTop;
      if (rectTop <= 18) {
        currentDivider = div;
        currentDividerOffset = rectTop;
      } else {
        break;
      }
    }

    if (currentDivider) {
      const label = currentDivider.getAttribute('data-date-label') || '';
      setStickyDateLabel(label);
      setShowStickyDate(currentDividerOffset < -4);
    } else {
      setShowStickyDate(false);
    }
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setTimeTicker(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  const handleEnablePush = async () => {
      const p = await Notification.requestPermission();
      setPermission(p);
      if (p === 'granted') {
          const { subscribeToPushNotifications } = await import('../utils/pushService');
          subscribeToPushNotifications();
      }
  };

  useEffect(() => {
    if (projects.length === 0) fetchProjects();
  }, [projects, fetchProjects]);

  useEffect(() => {
    if (!user) {
      navigate('/login');
      return;
    }
    if (user.role === 'USER' && user.approvalStatus === 'PENDING') {
      return;
    }
    
    if (projectId) {
      getProjectMessages(projectId);
    }
  }, [user, navigate, projectId, getProjectMessages]);

  useEffect(() => {
    if (projectId && currentProject && user) {
      // Set E2EE encryption target: the OTHER person in this conversation
      const others = [currentProject.admin, ...(currentProject.collaborators || [])].filter(m => {
        if (!m) return false;
        const mId = (m._id || m).toString();
        return mId !== user._id.toString();
      });
      if (others.length > 0) {
        const recipientId = (others[0]._id || others[0]).toString();
        setActiveRecipientId(recipientId);
        useChatStore.getState().redecryptCurrentMessages?.();
      }
    }
  }, [projectId, currentProject, user, setActiveRecipientId]);

  useEffect(() => {
    if (socket && projectId) {
      // Connect to the specific project room immediately if socket is alive
      if (socket.connected) {
          socket.emit("join_project", projectId);
          socket.emit("project_messages_seen", { projectId, userId: user?._id });
      }

      // CRITICAL: Rejoin room and flush queue whenever auto-reconnect succeeds
      const onConnectResume = () => {
          console.warn("[Lifecycle] Socket successfully (re)connected, syncing room state");
          socket.emit("join_project", projectId);
          syncMissedMessages(projectId);
          useChatStore.getState().flushPendingMessages(socket);
      };
      socket.on('connect', onConnectResume);

      const handleReceiveMsg = (msg) => {
        // Since we are in the room, any message received is for this project
        addMessage(msg);
        
        // Push Notification & Sound if not the sender
        const incomingSenderId = typeof msg.sender === 'object' ? msg.sender?._id : msg.sender;
        if (user?._id && incomingSenderId !== user._id) {
            if (isScrolledUpRef.current || !isNearBottomRef.current) {
                setUnreadScrollCount(prev => prev + 1);
            }
            
            socket.emit("project_message_delivered", { messageId: msg._id, projectId, receiverId: user._id });
            
            const isFocused = document.visibilityState === 'visible' && document.hasFocus();
            
            // Only emit SEEN if the user is actively looking at the window
            if (isFocused) {
                socket.emit("project_messages_seen", { projectId, userId: user._id });
            }
            
            playNotificationSound();
        }
      };

      socket.on('receive_project_message', handleReceiveMsg);

      const handleClear = () => {
         clearMessagesLocally();
      };
      const handleMessageEdited = (msg) => updateMessage(msg);
      const handleMessageDeleted = ({messageId}) => deleteMessageLocally(messageId);
      const handleReactionUpdated = (msg) => updateMessage(msg);
      const handleStatusUpdate = ({messageId, status}) => updateMessageStatus(messageId, status);
      const handleProjectRead = ({readerId}) => updateProjectMessagesStatus(projectId, 'READ', readerId);
      const handleDisplayTyping = ({senderId, name}) => user?._id && senderId !== user._id && setTypingUsers(prev => new Map(prev).set(senderId, name));
      const handleHideTyping = ({senderId}) => {
          setTypingUsers(prev => {
              const newMap = new Map(prev);
              newMap.delete(senderId);
              return newMap;
          });
      };

      socket.on('chat_cleared', handleClear);
      socket.on('message_edited', handleMessageEdited);
      socket.on('message_deleted', handleMessageDeleted);
      socket.on('message_reaction_updated', handleReactionUpdated);
      socket.on('message_status_update', handleStatusUpdate);
      socket.on('project_status_read', handleProjectRead);
      const handleProjectDeleted = ({ projectId: deletedId }) => {
        if (deletedId === projectId) {
          alert('This chat project has been deleted.');
          navigate('/dashboard');
        }
      };

      socket.on('display_typing_project', handleDisplayTyping);
      socket.on('hide_typing_project', handleHideTyping);
      socket.on('project:deleted', handleProjectDeleted);

      return () => {
        socket.off('connect', onConnectResume);
        socket.off('receive_project_message', handleReceiveMsg);
        socket.off('chat_cleared', handleClear);
        socket.off('message_edited', handleMessageEdited);
        socket.off('message_deleted', handleMessageDeleted);
        socket.off('message_reaction_updated', handleReactionUpdated);
        socket.off('message_status_update', handleStatusUpdate);
        socket.off('project_status_read', handleProjectRead);
        socket.off('display_typing_project', handleDisplayTyping);
        socket.off('hide_typing_project', handleHideTyping);
        socket.off('project:deleted', handleProjectDeleted);
      };
    }
  }, [socket, projectId, addMessage, updateMessage, deleteMessageLocally, updateMessageStatus, updateProjectMessagesStatus, user, navigate]);

  useLayoutEffect(() => {
    const container = messagesContainerRef.current;
    const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
    const lastMsgKey = lastMsg ? (lastMsg._id || lastMsg.clientMessageId || null) : null;
    const prevLastKey = prevLastMsgKeyRef.current;
    const prevCount = prevMsgCountRef.current;

    prevLastMsgKeyRef.current = lastMsgKey;
    prevMsgCountRef.current = messages.length;

    if (!container) return;

    // 1. Initial chat load: jump directly to the bottom once
    if (!hasInitialScrolledRef.current && !isMessagesLoading && messages.length > 0) {
      hasInitialScrolledRef.current = true;
      isNearBottomRef.current = true;
      isScrolledUpRef.current = false;
      setShowScrollArrow(false);
      setUnreadScrollCount(0);
      container.scrollTop = container.scrollHeight;
      requestAnimationFrame(updateStickyDate);
      return;
    }

    // 2. User explicitly sent a message (or clicked scroll-to-bottom): always scroll to bottom
    if (shouldForceScrollBottomRef.current) {
      shouldForceScrollBottomRef.current = false;
      isNearBottomRef.current = true;
      isScrolledUpRef.current = false;
      setShowScrollArrow(false);
      setUnreadScrollCount(0);
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      requestAnimationFrame(updateStickyDate);
      return;
    }

    // 3. New message appended at bottom while user is ALREADY at the bottom
    const isNewMessageAppended =
      lastMsgKey &&
      prevLastKey &&
      lastMsgKey !== prevLastKey &&
      messages.length >= prevCount;

    if (isNewMessageAppended && isNearBottomRef.current && !isScrolledUpRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }

    // Always re-evaluate sticky date after message updates (e.g. prepends, day rollover)
    requestAnimationFrame(updateStickyDate);
  }, [messages, isMessagesLoading, updateStickyDate]);

  useEffect(() => {
    updateStickyDate();
  }, [timeTicker, updateStickyDate]);

  const updateSendButtonStyles = (val, img = pendingImage) => {
      // Maintained for backward compatibility; button state is now fully reactive
      setInputText(val);
  };

  const handleStartEdit = (msg) => {
    if (!msg || msg.deleted || msg.messageType !== 'TEXT') return;
    setReplyingTo(null);
    setPendingImage(null);
    setEditingMessage(msg);
    setInputText(msg.content);
    if (textareaRef.current) {
      textareaRef.current.value = msg.content;
      textareaRef.current.style.height = 'auto';
      setTimeout(() => {
        if (textareaRef.current) {
          const scrollH = textareaRef.current.scrollHeight;
          textareaRef.current.style.height = `${Math.min(scrollH, isMobile ? 120 : 160)}px`;
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(msg.content.length, msg.content.length);
        }
      }, 40);
    }
    setActiveMenuMsgId(null);
  };

  const handleCancelEdit = () => {
    setEditingMessage(null);
    setInputText('');
    if (textareaRef.current) {
      textareaRef.current.value = '';
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleTyping = (e) => {
      const val = e.target.value;
      setInputText(val);
      
      if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
          const newHeight = Math.min(textareaRef.current.scrollHeight, isMobile ? 120 : 160);
          textareaRef.current.style.height = `${newHeight}px`;
      }

      const activeProject = projectId || (projects && projects[0] ? projects[0]._id : null);
      if (socket && activeProject && user) {
          if (!isTypingRef.current) {
              isTypingRef.current = true;
              socket.emit("typing_project", { senderId: user._id, projectId: activeProject, name: user.name || user.email?.split('@')[0] || 'User' });
          }
          if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
          typingTimeoutRef.current = setTimeout(() => {
              isTypingRef.current = false;
              socket.emit("stop_typing_project", { senderId: user._id, projectId: activeProject });
          }, 1500);
      }
  };

  const handleSend = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    if (isSending) return;

    const currentMessage = (textareaRef.current?.value || inputText || '').trim();
    const activeProject = projectId || (projects && projects[0] ? projects[0]._id : null);
    
    // Check if empty (no image, no video, and no text)
    if (!currentMessage && !pendingImage && !pendingVideo) return;

    if (!activeProject) {
        alert("Please select or open a project chat to send messages.");
        return;
    }

    setIsSending(true);
    // Anti-hang safety timeout: under NO circumstances allow isSending to stay true for > 5s
    const unlockTimer = setTimeout(() => setIsSending(false), 5000);

    try {
        const currentReplyToId = replyingTo?.id || null;
        setReplyingTo(null);
        setShowEmojiPicker(false);
        setInputText('');
        if (textareaRef.current) {
            textareaRef.current.value = '';
            textareaRef.current.style.height = 'auto'; 
        }
        if (fileInputRef.current) fileInputRef.current.value = '';
        if (videoInputRef.current) videoInputRef.current.value = '';
        
        const msgOptions = {
            selfDestructDuration: selfDestructTimer,
            viewOnce: isViewOnceMedia
        };

        if (pendingImage) {
            shouldForceScrollBottomRef.current = true;
            sendProjectMessage(activeProject, pendingImage, currentReplyToId, 'IMAGE', msgOptions).catch(err => console.error(err));
            setPendingImage(null);
            setIsViewOnceMedia(false);
        }

        if (pendingVideo) {
            shouldForceScrollBottomRef.current = true;
            sendProjectMessage(activeProject, pendingVideo, currentReplyToId, 'VIDEO', msgOptions).catch(err => console.error(err));
            setPendingVideo(null);
            setVideoInfo(null);
            setIsViewOnceMedia(false);
        }
        
        if (currentMessage) {
            if (editingMessage && !pendingImage && !pendingVideo) {
                const targetMsgId = editingMessage._id;
                setEditingMessage(null);
                await useChatStore.getState().editProjectMessage(targetMsgId, activeProject, currentMessage);
            } else {
                shouldForceScrollBottomRef.current = true;
                // Async send in background without blocking UI
                sendProjectMessage(activeProject, currentMessage, currentReplyToId, 'TEXT', { selfDestructDuration: selfDestructTimer }).catch(err => console.error(err));
                
                if (currentMessage.toLowerCase().includes('@ai')) {
                    setAiStatus({ type: 'success', text: 'AI is triggered, replying...' });
                    apiFetch('/api/chats/ask-ai', {
                        method: 'POST',
                        body: JSON.stringify({ prompt: currentMessage })
                    })
                    .then(async res => {
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok) throw new Error(data.message || 'Server error or missing Gemini key');
                        return data;
                    })
                    .then(data => {
                        setAiStatus(null);
                        if (data.response) {
                            sendProjectMessage(activeProject, "🤖 AI:\n\n" + data.response, null, 'TEXT').catch(err => console.error(err));
                        }
                    })
                    .catch(e => {
                        console.error("AI Error:", e);
                        setAiStatus({ type: 'error', text: 'AI Error: ' + e.message });
                        setTimeout(() => setAiStatus(null), 5000);
                    });
                }
            }
        }
        
        if (socket && typingTimeoutRef.current && user) {
            clearTimeout(typingTimeoutRef.current);
            socket.emit("stop_typing_project", { senderId: user._id, projectId: activeProject });
        }
    } catch (err) {
        console.error("Message send failed:", err);
    } finally {
        clearTimeout(unlockTimer);
        setIsSending(false);
    }
  };

  const handleRemoteEmergencyWipe = () => {
    if (window.confirm("⚠️ EMERGENCY NUKE: Are you sure you want to permanently shred all messages in this chat from BOTH devices and the server? This cannot be undone.")) {
      if (socket && projectId) {
        socket.emit('remote_wipe:execute', { projectId }, (res) => {
          if (res?.success) {
            alert('💥 All messages shredded permanently.');
          }
        });
      }
    }
  };

  const handleImageSelect = (e) => {
    try {
      const file = e?.target?.files?.[0];
      if (!file) return;
      if (file.size > 25 * 1024 * 1024) {
        if (e.target) e.target.value = '';
        return alert('File is too large! Maximum 25MB allowed.');
      }

      const reader = new FileReader();
      reader.onerror = () => {
        alert('Could not read the selected image. Please try another file.');
      };
      reader.onload = (event) => {
         const dataUrl = event?.target?.result;
         if (!dataUrl || typeof dataUrl !== 'string') return;
         const img = new window.Image();
         img.onerror = () => {
           alert('Unsupported or corrupted image file.');
         };
         img.onload = () => {
             try {
               const canvas = document.createElement('canvas');
               let { width, height } = img;
               if (!width || !height) {
                 setPendingVideo(null);
                 setVideoInfo(null);
                 setPendingImage(dataUrl);
                 updateSendButtonStyles(textareaRef.current?.value || '', dataUrl);
                 return;
               }
               const MAX_SIZE = 1200;

               if (width > height) {
                   if (width > MAX_SIZE) {
                       height = Math.round(height * (MAX_SIZE / width));
                       width = MAX_SIZE;
                   }
               } else {
                   if (height > MAX_SIZE) {
                       width = Math.round(width * (MAX_SIZE / height));
                       height = MAX_SIZE;
                   }
               }

               canvas.width = width;
               canvas.height = height;
               const ctx = canvas.getContext('2d');
               if (!ctx) {
                 setPendingVideo(null);
                 setVideoInfo(null);
                 setPendingImage(dataUrl);
                 updateSendButtonStyles(textareaRef.current?.value || '', dataUrl);
                 return;
               }
               ctx.drawImage(img, 0, 0, width, height);

               // Aggressive optimization: 0.6 quality JPEG
               const compressedDataUrl = canvas.toDataURL('image/jpeg', 0.6);
               setPendingVideo(null);
               setVideoInfo(null);
               setPendingImage(compressedDataUrl);
               updateSendButtonStyles(textareaRef.current?.value || '', compressedDataUrl);
             } catch (compressErr) {
               console.warn('Image compression fallback:', compressErr);
               setPendingVideo(null);
               setVideoInfo(null);
               setPendingImage(dataUrl);
               updateSendButtonStyles(textareaRef.current?.value || '', dataUrl);
             }
         };
         img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    } catch (err) {
      console.error('handleImageSelect error:', err);
    } finally {
      if (e?.target) e.target.value = '';
    }
  };
  
  const handleVideoSelect = (e) => {
    try {
      const file = e?.target?.files?.[0];
      if (!file) return;
      // 25MB safety cap for encrypted video
      if (file.size > 25 * 1024 * 1024) {
        alert('Video file is too large! Maximum 25MB allowed for encrypted transfer.');
        if (e.target) e.target.value = '';
        return;
      }

      setPendingImage(null);
      setVideoInfo({ name: file.name || 'Video', size: (file.size / (1024 * 1024)).toFixed(1) + ' MB' });

      const reader = new FileReader();
      reader.onload = (event) => {
        if (event?.target?.result) {
          setPendingVideo(event.target.result);
          updateSendButtonStyles(textareaRef.current?.value || '', event.target.result);
        }
      };
      reader.onerror = () => {
        alert('Could not read video file. Please try another video.');
      };
      reader.readAsDataURL(file);
    } catch (err) {
      console.error('handleVideoSelect error:', err);
    } finally {
      if (e?.target) e.target.value = '';
    }
  };

  const handleClearChat = () => {
    if (window.confirm("Are you sure you want to completely clear this chat for everyone?")) {
        clearProjectChat(projectId);
    }
  };

  const renderedMessages = useMemo(() => {
                if (isMessagesLoading) {
                  return (
                    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', width: '100%' }}>
                      <Loader2 size={32} className="lucide-spin" style={{ color: '#3B82F6' }} />
                    </div>
                  );
                }

                // SECURE LOCAL SEARCH FILTER
                let displayMessages = messages;
                if (showSearchInput && searchQuery.trim().length > 0) {
                    const q = searchQuery.toLowerCase();
                    displayMessages = messages.filter(msg => 
                        msg.messageType === 'TEXT' && 
                        !msg.deleted && 
                        msg.content && 
                        msg.content.toLowerCase().includes(q)
                    );
                }

                if (!displayMessages || displayMessages.length === 0) {
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', opacity: 0.5, gap: '16px' }}>
                      <MessageSquare size={48} style={{ color: '#64748B' }} />
                      <p style={{ color: '#94A3B8', fontSize: '15px' }}>
                          {showSearchInput ? "No matches found in loaded history" : "No messages in this chat yet."}
                      </p>
                    </div>
                  );
                }

                const dayGroups = [];
                let lastDayKey = null;
                displayMessages.forEach((msg) => {
                    const msgDate = getMessageDate(msg);
                    const dayKey = getCalendarDayKey(msgDate);
                    if (dayKey !== lastDayKey) {
                        dayGroups.push({
                            dayKey,
                            dayLabel: formatChatDateLabel(msgDate),
                            items: [msg]
                        });
                        lastDayKey = dayKey;
                    } else {
                        dayGroups[dayGroups.length - 1].items.push(msg);
                    }
                });

                return dayGroups.map((group) => (
                  <React.Fragment key={group.dayKey}>
                    {/* Inline Calendar Day Pill */}
                    <div
                      className="chat-date-divider"
                      data-date-label={group.dayLabel}
                      style={{
                        display: 'flex',
                        justifyContent: 'center',
                        alignItems: 'center',
                        margin: '16px 0 14px 0',
                        pointerEvents: 'none',
                        userSelect: 'none'
                      }}
                    >
                      <span style={{
                        backgroundColor: 'rgba(15, 23, 42, 0.88)',
                        color: '#94A3B8',
                        fontSize: '12px',
                        fontWeight: '600',
                        padding: '5px 14px',
                        borderRadius: '999px',
                        border: '1px solid #1E293B',
                        boxShadow: '0 2px 6px rgba(0,0,0,0.25)',
                        fontFamily: '"Inter", sans-serif',
                        letterSpacing: '0.2px'
                      }}>
                        {group.dayLabel}
                      </span>
                    </div>
                    {group.items.map((msg, index) => {
                  // CALL_RECORD: render as call bubble, skip normal message rendering
                  if (msg.messageType === 'CALL_RECORD') {
                      return <CallRecordBubble key={msg._id || index} message={msg} />;
                  }

                  const senderId = typeof msg.sender === 'object' ? msg.sender?._id : msg.sender;
                  const isMine = user?._id ? senderId === user._id : false;
                  const isAI = typeof msg.content === 'string' && msg.content.startsWith('🤖 AI:');
                  
                  // Safe fallback parsing for incoming messages regardless of backend Mongoose population status
                  let senderDisplay = 'Teammate';
                  if (typeof msg.sender === 'object' && msg.sender?.email) {
                    senderDisplay = msg.sender.name || msg.sender.email.split('@')[0];
                  } else if (currentProject) {
                    const matchedMember = [currentProject.admin, ...(currentProject.collaborators || [])].find(m => m && (m._id === senderId || m === senderId));
                    if (matchedMember && typeof matchedMember === 'object' && matchedMember.email) {
                      senderDisplay = matchedMember.name || matchedMember.email.split('@')[0];
                    }
                  }

                  const handleTouchStart = (e) => {
                    e.currentTarget.style.transition = 'none';
                    e.currentTarget.dataset.startX = e.touches[0].clientX;
                    e.currentTarget.dataset.swiping = 'true';
                  };

                  const handleTouchMove = (e) => {
                    if (e.currentTarget.dataset.swiping !== 'true') return;
                    const startX = parseFloat(e.currentTarget.dataset.startX);
                    const currentX = e.touches[0].clientX;
                    const diffX = currentX - startX;
                    
                    // Incoming (left side) -> swipe right. Outgoing (right side) -> swipe left
                    const isValidSwipe = isMine ? (diffX < 0 && diffX > -80) : (diffX > 0 && diffX < 80);
                    
                    if (isValidSwipe) {
                       e.currentTarget.style.transform = `translateX(${diffX}px)`;
                       const icon = e.currentTarget.querySelector('.swipe-reply-icon');
                       if (icon) {
                         icon.style.opacity = Math.min(Math.abs(diffX) / 50, 1);
                       }
                    }
                  };

                  const handleTouchEnd = (e, msg) => {
                    e.currentTarget.dataset.swiping = 'false';
                    const startX = parseFloat(e.currentTarget.dataset.startX);
                    const endX = e.changedTouches[0].clientX;
                    const diffX = endX - startX;

                    e.currentTarget.style.transition = 'transform 0.3s cubic-bezier(0.2, 0.8, 0.2, 1)';
                    e.currentTarget.style.transform = `translateX(0px)`;
                    
                    const icon = e.currentTarget.querySelector('.swipe-reply-icon');
                    if (icon) {
                       icon.style.transition = 'opacity 0.3s ease-out';
                       icon.style.opacity = 0;
                    }

                    if ((!isMine && diffX > 50) || (isMine && diffX < -50)) {
                      setReplyingTo({
                          id: msg._id || msg.id,
                          senderId: typeof msg.sender === 'object' ? (msg.sender?._id || msg.sender?.id) : msg.sender,
                          text: msg.content || msg.text,
                          messageType: msg.messageType,
                          deleted: msg.deleted
                      });
                    }
                    
                    setTimeout(() => {
                        if (e.currentTarget) e.currentTarget.style.transition = '';
                        if (icon) icon.style.transition = '';
                    }, 300);
                  };

                  const handleBubbleTouchStart = (e) => {
                      pressTimer.current = setTimeout(() => {
                           setActiveMenuMsgId(msg._id);
                           if (window.navigator && window.navigator.vibrate) window.navigator.vibrate(50);
                      }, 500);
                  };
                  const handleBubbleTouchEnd = () => {
                      if (pressTimer.current) clearTimeout(pressTimer.current);
                  };

                  return (
                    <div key={msg._id || msg.clientMessageId || `msg-${index}`} style={{ display: 'flex', justifyContent: isMine ? 'flex-end' : 'flex-start', marginBottom: '20px', width: '100%', maxWidth: '100%', overflowX: 'hidden', boxSizing: 'border-box' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', maxWidth: '85%', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', justifyContent: isMine ? 'flex-end' : 'flex-start' }}>
                          {!isMine && <div style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#2563EB' }} />}
                          <span style={{ fontSize: '12px', fontWeight: '600', color: '#94A3B8', fontFamily: '"Inter", sans-serif' }}>
                            {isAI ? 'AI Assistant' : (isMine ? (user?.name || user?.email?.split('@')[0] || 'You') : senderDisplay)}
                          </span>
                          <span style={{ fontSize: '11px', color: '#64748B', fontFamily: '"Inter", sans-serif', display: 'flex', alignItems: 'center', gap: '4px' }}>
                            {formatMessageTime(msg)}
                            {msg.selfDestructDuration > 0 && (
                                <span title={`Self-destruct timer: ${msg.selfDestructDuration}s`} style={{ color: '#f97316', display: 'inline-flex', alignItems: 'center', fontSize: '10px', background: 'rgba(249, 115, 22, 0.15)', padding: '1px 4px', borderRadius: '4px', fontWeight: 'bold' }}>
                                    🔥 {msg.selfDestructDuration >= 3600 ? `${Math.round(msg.selfDestructDuration/3600)}h` : msg.selfDestructDuration >= 60 ? `${Math.round(msg.selfDestructDuration/60)}m` : `${msg.selfDestructDuration}s`}
                                </span>
                            )}
                            {isMine && (
                                msg.status === 'SENDING' ? <Clock size={12} opacity={0.6} title="Sending..." /> :
                                msg.status === 'FAILED' ? <span style={{ color: '#EF4444', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }} onClick={() => useChatStore.getState().retryMessage(msg.clientMessageId, projectId)} title="Failed. Click to retry.">⚠️ Retry</span> :
                                msg.status === 'READ' ? <CheckCheck size={14} color="#60A5FA" /> :
                                msg.status === 'DELIVERED' ? <CheckCheck size={14} color="#94A3B8" /> :
                                <Check size={14} color="#94A3B8" />
                            )}
                          </span>
                        </div>
                        
                        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                          
                          {/* Swipe to reply icon indicator */}
                          <div className="swipe-reply-icon" style={{  
                            position: 'absolute', 
                            [isMine ? 'right' : 'left']: '-30px', 
                            opacity: 0, 
                            color: '#e2e8f0', 
                            backgroundColor: '#2563EB',
                            borderRadius: '50%',
                            padding: '4px',
                            display: 'flex',
                            justifyContent: 'center',
                            alignItems: 'center'
                          }}>
                            <Reply size={14} style={{ transform: isMine ? 'scaleX(-1)' : 'none' }} />
                          </div>

                          <div id={`msg-bubble-${msg._id}`} data-ismine={Boolean(isMine)} className="chat-bubble relative group" 
                            onTouchStart={(e) => { handleTouchStart(e); handleBubbleTouchStart(e); }}
                            onTouchMove={(e) => { handleTouchMove(e); handleBubbleTouchEnd(e); }}
                            onTouchEnd={(e) => { handleTouchEnd(e, msg); handleBubbleTouchEnd(e); }}
                            onTouchCancel={handleBubbleTouchEnd}
                            onContextMenu={(e) => { e.preventDefault(); setActiveMenuMsgId(msg._id); }}
                            style={{ 
                            background: isAI ? 'linear-gradient(135deg, #4C1D95 0%, #312E81 100%)' : (isMine ? 'linear-gradient(135deg, #2563EB 0%, #1D4ED8 100%)' : '#151E2F'), 
                            color: isMine || isAI ? '#ffffff' : '#F8FAFC',
                            padding: '12px 16px', 
                            borderRadius: isMine ? '16px 16px 4px 16px' : '16px 16px 16px 4px',
                            border: isMine ? 'none' : '1px solid #243044',
                            wordBreak: 'break-word',
                            overflowWrap: 'anywhere',
                            whiteSpace: 'pre-wrap',
                            minWidth: 0,
                            maxWidth: '100%',
                            boxSizing: 'border-box',
                            lineHeight: '1.5',
                            fontSize: '15px', 
                            fontFamily: '"Inter", sans-serif',
                            boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
                            userSelect: 'none', // Prevent text selection on mobile swipe
                            zIndex: 2
                          }}>
                            {/* Hover Actions Menu Desktop/Mobile */}
                            {!isMobile && (
                            <div 
                              style={{
                                position: 'absolute',
                                top: '50%',
                                [isMine ? 'left' : 'right']: isMine ? (msg.deleted ? '-70px' : '-130px') : '-70px',
                                transform: 'translateY(-50%)',
                                display: 'flex',
                                gap: '6px',
                                opacity: 0,
                                visibility: 'hidden',
                                transition: 'opacity 0.2s',
                              }}
                              className="md-show-on-hover"
                            >
                                <div title="React" onClick={() => setReactionMsgId(reactionMsgId === msg._id ? null : msg._id)} style={{ width: '30px', height: '30px', borderRadius: '50%', backgroundColor: '#111827', border: '1px solid #243044', display: 'flex', justifyContent: 'center', alignItems: 'center', cursor: 'pointer', color: '#94A3B8' }} onMouseEnter={e => { e.currentTarget.style.color = '#F8FAFC'; e.currentTarget.style.backgroundColor = '#1E293B'; }} onMouseLeave={e => { e.currentTarget.style.color = '#94A3B8'; e.currentTarget.style.backgroundColor = '#111827'; }}><Smile size={14} /></div>
                                {!msg.deleted && <div title="Reply" onClick={() => setReplyingTo({ id: msg._id || msg.id, senderId: typeof msg.sender === 'object' ? (msg.sender?._id || msg.sender?.id) : msg.sender, text: msg.content || msg.text, messageType: msg.messageType, deleted: msg.deleted })} style={{ width: '30px', height: '30px', borderRadius: '50%', backgroundColor: '#111827', border: '1px solid #243044', display: 'flex', justifyContent: 'center', alignItems: 'center', cursor: 'pointer', color: '#94A3B8' }} onMouseEnter={e => { e.currentTarget.style.color = '#F8FAFC'; e.currentTarget.style.backgroundColor = '#1E293B'; }} onMouseLeave={e => { e.currentTarget.style.color = '#94A3B8'; e.currentTarget.style.backgroundColor = '#111827'; }}><Reply size={14} /></div>}
                                {isMine && !msg.deleted && msg.messageType === 'TEXT' && <div title="Edit" onClick={() => handleStartEdit(msg)} style={{ width: '30px', height: '30px', borderRadius: '50%', backgroundColor: '#111827', border: '1px solid #243044', display: 'flex', justifyContent: 'center', alignItems: 'center', cursor: 'pointer', color: '#94A3B8' }} onMouseEnter={e => { e.currentTarget.style.color = '#F8FAFC'; e.currentTarget.style.backgroundColor = '#1E293B'; }} onMouseLeave={e => { e.currentTarget.style.color = '#94A3B8'; e.currentTarget.style.backgroundColor = '#111827'; }}><Pencil size={14} /></div>}
                                {isMine && !msg.deleted && <div title="Delete" onClick={() => { if(user?._id && socket && window.confirm('Delete message for everyone?')) socket.emit("delete_project_message", { messageId: msg._id, senderId: user._id, projectId }); }} style={{ width: '30px', height: '30px', borderRadius: '50%', backgroundColor: '#111827', border: '1px solid #243044', display: 'flex', justifyContent: 'center', alignItems: 'center', cursor: 'pointer', color: '#94A3B8' }} onMouseEnter={e => { e.currentTarget.style.color = '#EF4444'; e.currentTarget.style.backgroundColor = '#1E293B'; }} onMouseLeave={e => { e.currentTarget.style.color = '#94A3B8'; e.currentTarget.style.backgroundColor = '#111827'; }}><Trash2 size={14} /></div>}
                            </div>
                            )}
                            
                            {/* Unified Context Menu (Desktop Dropdown / Mobile Bottom Sheet) */}
                            {activeMenuMsgId === msg._id && (
                                <>
                                  {/* Mobile Background Overlay */}
                                  {isMobile && <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 100, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(2px)' }} onPointerDown={() => setActiveMenuMsgId(null)} />}
                                  {/* Desktop Background Capture */}
                                  {!isMobile && <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 100 }} onPointerDown={() => setActiveMenuMsgId(null)} onContextMenu={(e) => { e.preventDefault(); setActiveMenuMsgId(null); }} />}
                                  
                                  <div 
                                    ref={isMobile ? null : activeMenuRef}
                                    style={isMobile ? {
                                      position: 'fixed',
                                      bottom: 0,
                                      left: 0,
                                      right: 0,
                                      backgroundColor: '#111827',
                                      borderTop: '1px solid #243044',
                                      borderRadius: '24px 24px 0 0',
                                      padding: '16px 20px',
                                      paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 20px))',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: '4px',
                                      zIndex: 101,
                                      boxShadow: '0 -8px 24px rgba(0,0,0,0.6)',
                                      maxHeight: '80vh',
                                      overflowY: 'auto',
                                      animation: 'slideUp 0.25s cubic-bezier(0.2, 0.8, 0.2, 1) forwards'
                                    } : { 
                                      position: 'fixed', 
                                      opacity: 0, 
                                      visibility: 'hidden',
                                      backgroundColor: '#111827', 
                                      border: '1px solid #243044', 
                                      borderRadius: '12px', 
                                      padding: '8px', 
                                      display: 'flex', 
                                      flexDirection: 'column', 
                                      gap: '2px', 
                                      zIndex: 101, 
                                      boxShadow: '0 8px 24px rgba(0,0,0,0.5)', 
                                      minWidth: '200px', 
                                      maxWidth: 'calc(100vw - 24px)', 
                                      maxHeight: '400px', 
                                      overflowY: 'auto',
                                      transform: 'scale(0.95)',
                                      transition: 'opacity 0.15s ease-out, transform 0.15s ease-out'
                                    }}>
                                      
                                      {/* Mobile Drag Handle */}
                                      {isMobile && <div style={{ width: '40px', height: '5px', backgroundColor: '#334155', borderRadius: '10px', alignSelf: 'center', marginBottom: '12px' }} />}
                                      {/* DESKTOP QUICK REACTIONS STRIP */}
                                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 10px', marginBottom: '4px', backgroundColor: '#0F172A', borderRadius: '8px', userSelect: 'none' }}>
                                          {['👍', '❤️', '😂', '😮', '😢', '🙏'].map(emoji => (
                                              <div key={emoji} onClick={(e) => { 
                                                   e.stopPropagation();
                                                   if (socket && user?._id && msg?._id) {
                                                     socket.emit("project_message_reaction", { messageId: msg._id, userId: user._id, reaction: emoji, projectId });
                                                   }
                                                   setActiveMenuMsgId(null);
                                              }} style={{ fontSize: '20px', cursor: 'pointer', transform: 'scale(1)', transition: 'transform 0.1s' }} onMouseEnter={e => e.currentTarget.style.transform='scale(1.2)'} onMouseLeave={e => e.currentTarget.style.transform='scale(1)'}>
                                                  {emoji}
                                              </div>
                                          ))}
                                          <div onClick={(e) => { e.stopPropagation(); if (msg?._id) setReactionMsgId(msg._id); setActiveMenuMsgId(null); }} style={{ fontSize: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '28px', height: '28px', backgroundColor: '#334155', borderRadius: '50%', cursor: 'pointer', color: '#F8FAFC' }} onMouseEnter={e => e.currentTarget.style.backgroundColor='#475569'} onMouseLeave={e => e.currentTarget.style.backgroundColor='#334155'}>
                                              <Plus size={16} />
                                          </div>
                                      </div>

                                      <div title="More Reactions" onClick={() => { setReactionMsgId(reactionMsgId === msg._id ? null : msg._id); setActiveMenuMsgId(null); }} style={{ color: '#94A3B8', padding: '12px 10px', display: 'flex', alignItems: 'center', gap: '12px', fontSize: '15.5px', cursor: 'pointer', borderRadius: '6px' }} onMouseEnter={e=>e.currentTarget.style.backgroundColor='#1E293B'} onMouseLeave={e=>e.currentTarget.style.backgroundColor='transparent'}><Smile size={20} /> More Reactions</div>
                                      
                                      <div style={{ height: '1px', backgroundColor: isMobile ? '#1E293B' : '#243044', margin: '4px 0' }} />
                                      
                                      {!msg.deleted && msg.messageType === 'TEXT' && <div title="Copy" onClick={() => { navigator.clipboard.writeText(msg.content); setActiveMenuMsgId(null); }} style={{ color: '#94A3B8', padding: '12px 10px', display: 'flex', alignItems: 'center', gap: '12px', fontSize: '15.5px', cursor: 'pointer', borderRadius: '6px' }} onMouseEnter={e=>e.currentTarget.style.backgroundColor='#1E293B'} onMouseLeave={e=>e.currentTarget.style.backgroundColor='transparent'}><Copy size={20} /> Copy Text</div>}
                                      {!msg.deleted && <div title="Reply" onClick={() => { setReplyingTo({ id: msg._id || msg.id, senderId: typeof msg.sender === 'object' ? (msg.sender?._id || msg.sender?.id) : msg.sender, text: msg.content || msg.text, messageType: msg.messageType, deleted: msg.deleted }); setActiveMenuMsgId(null); }} style={{ color: '#94A3B8', padding: '12px 10px', display: 'flex', alignItems: 'center', gap: '12px', fontSize: '15.5px', cursor: 'pointer', borderRadius: '6px' }} onMouseEnter={e=>e.currentTarget.style.backgroundColor='#1E293B'} onMouseLeave={e=>e.currentTarget.style.backgroundColor='transparent'}><Reply size={20} /> Reply</div>}
                                      {isMine && !msg.deleted && msg.messageType === 'TEXT' && <div title="Edit" onClick={() => handleStartEdit(msg)} style={{ color: '#94A3B8', padding: '12px 10px', display: 'flex', alignItems: 'center', gap: '12px', fontSize: '15.5px', cursor: 'pointer', borderRadius: '6px' }}><Pencil size={20} /> Edit</div>}
                                      
                                      <div style={{ height: '1px', backgroundColor: isMobile ? '#1E293B' : '#243044', margin: '4px 0' }} />
                                      <div title="Delete for me" onClick={() => { setActiveMenuMsgId(null); useChatStore.getState().removeMessageFromUI(msg._id); }} style={{ color: '#EF4444', padding: '12px 10px', display: 'flex', alignItems: 'center', gap: '12px', fontSize: '15.5px', cursor: 'pointer', borderRadius: '6px' }}><Trash2 size={20} /> Delete for me</div>
                                      {isMine && !msg.deleted && <div title="Delete for everyone" onClick={() => { setActiveMenuMsgId(null); if(user?._id && socket && window.confirm('Delete message for everyone?')) socket.emit("delete_project_message", { messageId: msg._id, senderId: user._id, projectId }); }} style={{ color: '#EF4444', padding: '12px 10px', display: 'flex', alignItems: 'center', gap: '12px', fontSize: '15.5px', cursor: 'pointer', borderRadius: '6px' }}><Trash2 size={20} /> Delete for everyone</div>}
                                  </div>
                                </>
                            )}

                            {/* Reply Context Nested Block */}
                            {msg.replyTo && (() => {
                              const replySenderId = typeof msg.replyTo.senderId === 'object' ? msg.replyTo.senderId?._id?.toString() : msg.replyTo.senderId?.toString();
                              let replyDisplay = 'Teammate';
                              if (user?._id && replySenderId === user._id.toString()) {
                                replyDisplay = 'You';
                              } else if (currentProject) {
                                const matchedMember = [currentProject.admin, ...(currentProject.collaborators || [])].find(m => {
                                    if (!m) return false;
                                    const stringId = m._id ? m._id.toString() : m.toString();
                                    return stringId === replySenderId;
                                });
                                if (matchedMember && typeof matchedMember === 'object' && matchedMember.email) {
                                  replyDisplay = matchedMember.name || matchedMember.email.split('@')[0];
                                }
                              }
                              return (
                              <div 
                                onClick={() => {
                                  const targetId = typeof msg.replyTo === 'object' ? (msg.replyTo.id || msg.replyTo._id) : msg.replyTo;
                                  const element = document.getElementById(`msg-bubble-${targetId}`);
                                  if (element) {
                                      element.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                      element.classList.remove('highlight-flash');
                                      void element.offsetWidth; // trigger reflow
                                      element.classList.add('highlight-flash');
                                  }
                                }}
                                onMouseEnter={e => e.currentTarget.style.backgroundColor = isMine ? 'rgba(0,0,0,0.25)' : 'rgba(0,0,0,0.35)'}
                                onMouseLeave={e => e.currentTarget.style.backgroundColor = isMine ? 'rgba(0,0,0,0.15)' : 'rgba(0,0,0,0.25)'}
                                style={{
                                backgroundColor: isMine ? 'rgba(0,0,0,0.15)' : 'rgba(0,0,0,0.25)',
                                borderLeft: `3px solid ${isMine ? '#93C5FD' : '#2563EB'}`,
                                padding: '8px 12px',
                                borderRadius: '6px',
                                marginBottom: '10px',
                                fontSize: '13px',
                                cursor: 'pointer',
                                transition: 'background-color 0.2s',
                              }}>
                                <div style={{ fontWeight: '600', color: isMine ? '#BFDBFE' : '#60A5FA', marginBottom: '2px' }}>
                                  {replyDisplay}
                                </div>
                                <div style={{ color: isMine ? '#E0F2FE' : '#94A3B8', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                  {msg.replyTo.messageType === 'IMAGE' && <ImageIcon size={12} />}
                                  {msg.replyTo.messageType === 'VIDEO' && <VideoIcon size={12} />}
                                  {msg.replyTo.messageType === 'IMAGE' ? 'Photo' : msg.replyTo.messageType === 'VIDEO' ? 'Video' : msg.replyTo.text}
                                </div>
                              </div>
                              );
                            })()}
                            
                            {msg.deleted ? (
                                <div style={{ fontStyle: 'italic', color: isMine ? 'rgba(255,255,255,0.7)' : '#94A3B8', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                    <Trash2 size={14} opacity={0.6}/> This message was deleted
                                </div>
                            ) : msg.viewOnce ? (
                                msg.viewed ? (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: isMine ? 'rgba(255,255,255,0.7)' : '#94A3B8', fontStyle: 'italic', padding: '6px 12px', background: 'rgba(0,0,0,0.2)', borderRadius: '8px', border: '1px dashed #334155' }}>
                                        <EyeIcon size={16} opacity={0.5} /> Opened View-Once Media (Burned 🔥)
                                    </div>
                                ) : (
                                    <div 
                                        onClick={() => setViewOnceActiveMsg(msg)}
                                        style={{ 
                                            display: 'flex', 
                                            alignItems: 'center', 
                                            gap: '12px', 
                                            cursor: 'pointer', 
                                            background: 'linear-gradient(135deg, rgba(236, 72, 153, 0.25), rgba(168, 85, 247, 0.25))', 
                                            border: '1px solid rgba(236, 72, 153, 0.5)', 
                                            borderRadius: '12px', 
                                            padding: '10px 14px',
                                            boxShadow: '0 4px 12px rgba(236, 72, 153, 0.2)',
                                            userSelect: 'none'
                                        }}
                                    >
                                        <div style={{ width: '34px', height: '34px', borderRadius: '50%', background: '#ec4899', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', fontSize: '15px', boxShadow: '0 0 10px rgba(236, 72, 153, 0.6)' }}>
                                            ①
                                        </div>
                                        <div>
                                            <div style={{ fontWeight: '700', fontSize: '13.5px', color: '#f472b6' }}>
                                                {msg.messageType === 'VIDEO' ? 'View-Once Video' : 'View-Once Photo'}
                                            </div>
                                            <div style={{ fontSize: '11px', color: '#cbd5e1' }}>
                                                Tap to open (5s countdown 🔥)
                                            </div>
                                        </div>
                                    </div>
                                )
                            ) : msg.messageType === 'IMAGE' ? (
                                <div style={{ position: 'relative', display: 'inline-block' }}>
                                    <img src={msg.content} alt="Shared UI" draggable={false} style={{ maxWidth: '280px', maxHeight: '280px', borderRadius: '8px', cursor: 'pointer', display: 'block' }} onClick={() => setShowImageLightbox(msg.content)} />
                                    <button 
                                        type="button" 
                                        onClick={(e) => { e.stopPropagation(); downloadMediaFile(msg.content, 'PHOTO'); }}
                                        title="Save to Gallery"
                                        style={{ position: 'absolute', bottom: '8px', right: '8px', backgroundColor: 'rgba(15, 23, 42, 0.85)', color: '#FFFFFF', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '50%', width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', backdropFilter: 'blur(4px)', transition: 'all 0.15s' }}
                                    >
                                        <Download size={15} />
                                    </button>
                                </div>
                            ) : msg.messageType === 'VIDEO' ? (
                                <div style={{ position: 'relative', maxWidth: '320px', borderRadius: '10px', overflow: 'hidden', backgroundColor: '#0B1120', border: '1px solid #243044' }}>
                                    <video 
                                        src={msg.content} 
                                        controls 
                                        playsInline
                                        preload="metadata"
                                        style={{ width: '100%', maxHeight: '240px', display: 'block', borderRadius: '8px 8px 0 0', outline: 'none', backgroundColor: '#000' }} 
                                    />
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 10px', fontSize: '11px', color: '#94A3B8', backgroundColor: '#111827' }}>
                                        <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                            <Shield size={12} color="#10B981" /> Encrypted Video
                                        </span>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                            <span style={{ cursor: 'pointer', color: '#10B981', display: 'flex', alignItems: 'center', gap: '3px', fontWeight: '500' }} onClick={() => downloadMediaFile(msg.content, 'VIDEO')} title="Save to Gallery">
                                                <Download size={13} /> Save
                                            </span>
                                            <span style={{ cursor: 'pointer', color: '#60A5FA', fontWeight: '500' }} onClick={() => setShowVideoLightbox(msg.content)}>
                                                Fullscreen
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            ) : (msg.content === '🔒 Encrypted message' || msg.decryptionState === 'FAILED_ROTATED' || msg.decryptionState === 'FAILED_CRYPTO') ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: isMine ? '#FDE047' : '#FBBF24', fontSize: '14.5px' }}>
                                        <Lock size={15} />
                                        <span style={{ fontWeight: '500' }}>Encrypted message</span>
                                    </div>

                                </div>
                            ) : (
                                renderMessageContent(msg.content)
                            )}

                            {msg.edited && !msg.deleted && <span style={{ fontSize: '11px', marginLeft: '6px', opacity: 0.7 }}>(edited)</span>}

                            {/* Reactions */}
                            {msg.reactions && msg.reactions.length > 0 && (
                                <div style={{ 
                                    position: 'absolute', 
                                    bottom: '-12px', 
                                    [isMine ? 'right' : 'left']: '16px', 
                                    display: 'flex', 
                                    alignItems: 'center',
                                    gap: '2px', 
                                    flexWrap: 'nowrap',
                                    backgroundColor: '#1E293B',
                                    padding: '2px 6px',
                                    borderRadius: '12px',
                                    border: '1px solid #334155',
                                    boxShadow: '0 2px 4px rgba(0,0,0,0.3)',
                                    zIndex: 5
                                }}>
                                    {Object.entries(msg.reactions.reduce((acc, r) => { acc[r.reaction] = (acc[r.reaction] || 0) + 1; return acc; }, {})).slice(0, 4).map(([emoji, count]) => (
                                        <div key={emoji} onClick={(e) => { e.stopPropagation(); if (user?._id && socket && msg?._id) socket.emit("project_message_reaction", { messageId: msg._id, userId: user._id, reaction: emoji, projectId }); }} style={{ fontSize: '13px', display: 'flex', alignItems: 'center', cursor: 'pointer', userSelect: 'none' }}>
                                            <span>{emoji}</span>
                                            {count > 1 && <span style={{ fontSize: '11px', marginLeft: '3px', color: '#CBD5E1', fontWeight: 'bold' }}>{count}</span>}
                                        </div>
                                    ))}
                                </div>
                            )}

                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
                  </React.Fragment>
                ));
              }, [messages, isMessagesLoading, user, currentProject, isMobile, activeMenuMsgId, reactionMsgId, projectId, showSearchInput, searchQuery, timeTicker]);

  if (user?.role === 'USER' && user?.approvalStatus === 'PENDING') {
    return (
      <div className="auth-container">
        <div className="auth-box" style={{ textAlign: 'center' }}>
          <h2>Waiting for Approval</h2>
          <p style={{ marginTop: '20px', color: 'var(--text-secondary)' }}>Your account is waiting for admin approval.</p>
          <div style={{ marginTop: '30px' }}>
            <button className="btn btn-secondary" onClick={() => logout()}>Logout</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mobile-chat-wrapper" style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, display: 'flex', flexDirection: 'column', backgroundColor: 'var(--bg-primary)', overflowX: 'hidden', width: '100%', maxWidth: '100%', minWidth: 0, boxSizing: 'border-box' }}>
      {/* Left Sidebar removed for full screen mode */}

      {/* FULL SCREEN CHAT AREA */}
      <div className="chat-main-area" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', backgroundColor: '#0B1120', overflow: 'hidden', width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}>
      
      {aiStatus && (
        <div style={{
          position: 'absolute', top: '70px', left: '50%', transform: 'translateX(-50%)', zIndex: 100,
          background: aiStatus.type === 'error' ? 'rgba(239, 68, 68, 0.9)' : 'rgba(16, 185, 129, 0.9)',
          backdropFilter: 'blur(10px)', color: 'white', padding: '10px 20px', borderRadius: '24px',
          display: 'flex', alignItems: 'center', gap: '8px', boxShadow: '0 4px 15px rgba(0,0,0,0.3)',
          fontFamily: '"Inter", sans-serif', fontSize: '13px', fontWeight: '500', animation: 'fadeInDown 0.3s ease'
        }}>
          {aiStatus.type === 'error' ? '⚠️' : '✨'}
          {aiStatus.text}
        </div>
      )}
        
        {/* Chat Header */}
        <div className="chat-header" style={{ 
          flexShrink: 0, 
          position: 'relative', 
          zIndex: 50, 
          padding: isMobile ? '10px 12px' : '14px 20px', 
          borderBottom: '1px solid #243044', 
          backgroundColor: '#0B1120', 
          display: 'flex', 
          alignItems: 'center', 
          justifyContent: 'space-between',
          gap: '8px',
          minWidth: 0,
          boxSizing: 'border-box'
        }}>
          {/* Left Title & Status Section (Strictly Single Responsive Line) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? '8px' : '12px', minWidth: 0, flex: 1, overflow: 'hidden' }}>
            <div 
              onClick={() => navigate('/projects')}
              title="Back to Chats"
              style={{ 
                backgroundColor: 'rgba(37, 99, 235, 0.15)', 
                color: '#3b82f6', 
                padding: isMobile ? '6px' : '8px', 
                borderRadius: '10px', 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
                transition: 'background-color 0.2s'
              }}
              onMouseEnter={e => e.currentTarget.style.backgroundColor = 'rgba(37, 99, 235, 0.25)'}
              onMouseLeave={e => e.currentTarget.style.backgroundColor = 'rgba(37, 99, 235, 0.15)'}
            >
              <MessageSquare size={isMobile ? 18 : 20} />
            </div>

            {/* Title + Status in ONE SINGLE LINE */}
            <div style={{ 
              display: 'flex', 
              alignItems: 'center', 
              gap: '6px', 
              minWidth: 0, 
              flex: 1, 
              overflow: 'hidden',
              whiteSpace: 'nowrap'
            }}>
              <span style={{ 
                fontWeight: '600', 
                fontSize: isMobile ? '13.5px' : '15px', 
                color: '#F8FAFC', 
                letterSpacing: '0.2px', 
                fontFamily: '"Inter", sans-serif',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flexShrink: 1,
                minWidth: 0
              }}>
                 {currentProject ? currentProject.name : 'ChatApp'}
              </span>

              <span style={{ color: '#475569', fontSize: '11px', flexShrink: 0, userSelect: 'none' }}>•</span>

              <span style={{ 
                fontSize: isMobile ? '11px' : '12px', 
                color: '#94A3B8', 
                fontFamily: '"Inter", sans-serif', 
                whiteSpace: 'nowrap',
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px'
              }}>
                {(() => {
                    if (!callTarget) return <span style={{ color: '#64748B' }}>Offline</span>;
                    
                    const targetId = callTarget._id ? callTarget._id.toString() : callTarget.toString();
                    if (onlineUsers.includes(targetId)) {
                        return (
                            <span style={{ color: '#25D366', display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: '500' }}>
                                <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#25D366', display: 'inline-block' }} />
                                Online
                            </span>
                        );
                    }
                    
                    // Fallback to real authStore tracked map, then object property
                    const reliableLastSeen = lastSeenMap && lastSeenMap[targetId] ? lastSeenMap[targetId] : callTarget.lastSeen;
                    
                    if (reliableLastSeen) {
                        return <span style={{ color: '#94A3B8' }}>{formatLastSeen(reliableLastSeen, isMobile)}</span>;
                    }

                    return <span style={{ color: '#64748B' }}>Offline</span>;
                })()}
              </span>
            </div>
          </div>

          {isMobile ? (
            <div className="mobile-header-menu" style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
              <EyeGuardMonitor 
                compact={true}
                onOpenSettings={() => setShowBioSettings(true)} 
                onOpenEnroll={() => setShowBioEnroll(true)} 
              />
              <VideoCallButton 
                receiverId={callTarget?._id || callTarget || 'unknown'} 
                receiverName={callTarget?.name || (callTarget?.email ? callTarget.email.split('@')[0] : 'Teammate')} 
                receiverAvatar={callTarget?.profilePicture || ''}
                receiverEmail={callTarget?.email || ''}
              />
              <VoiceCallButton 
                receiverId={callTarget?._id || callTarget || 'unknown'} 
                receiverName={callTarget?.name || (callTarget?.email ? callTarget.email.split('@')[0] : 'Teammate')} 
                receiverAvatar={callTarget?.profilePicture || ''}
                receiverEmail={callTarget?.email || ''}
              />
              <span className="icon-btn" style={{ padding: '6px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94A3B8', flexShrink: 0 }} aria-label="Menu" aria-expanded={showMobileMenu} onClick={() => setShowMobileMenu(!showMobileMenu)}>
                <MoreVertical size={18} />
              </span>
              {showMobileMenu && (
                <>
                  <div 
                    style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 40 }} 
                    onClick={() => setShowMobileMenu(false)}
                  />
                  <div style={{ position: 'absolute', top: '100%', right: '0', backgroundColor: '#111827', border: '1px solid #243044', borderRadius: '12px', padding: '8px', display: 'flex', flexDirection: 'column', gap: '4px', zIndex: 50, minWidth: '220px', boxShadow: '0 10px 25px -3px rgba(0, 0, 0, 0.7)' }}>

                    {/* 🔥 Burn Timer / Self-Destruct Messages */}
                    <div 
                      style={{ 
                        display: 'flex', 
                        alignItems: 'center', 
                        justifyContent: 'space-between', 
                        padding: '10px 12px', 
                        cursor: 'pointer', 
                        color: selfDestructTimer > 0 ? '#f97316' : '#cbd5e1', 
                        borderRadius: '6px', 
                        backgroundColor: selfDestructTimer > 0 ? 'rgba(249, 115, 22, 0.15)' : 'transparent', 
                        fontWeight: '600' 
                      }} 
                      onClick={() => { setShowBurnTimerModal(true); setShowMobileMenu(false); }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <Flame size={18} color={selfDestructTimer > 0 ? '#f97316' : '#94A3B8'} />
                        <span style={{ fontSize: '14px', fontFamily: '"Inter", sans-serif' }}>
                          🔥 Burn Timer ({selfDestructTimer === 0 ? 'Off' : selfDestructTimer >= 3600 ? `${Math.round(selfDestructTimer/3600)}h` : selfDestructTimer >= 60 ? `${Math.round(selfDestructTimer/60)}m` : `${selfDestructTimer}s`})
                        </span>
                      </div>
                      <span style={{ fontSize: '12px', color: '#f97316', fontWeight: 'bold' }}>›</span>
                    </div>

                    {/* 💥 Burn All (Remote Wipe) */}
                    <div 
                      style={{ 
                        display: 'flex', 
                        alignItems: 'center', 
                        gap: '12px', 
                        padding: '10px 12px', 
                        cursor: 'pointer', 
                        color: '#EF4444', 
                        borderRadius: '6px', 
                        backgroundColor: 'rgba(239, 68, 68, 0.15)', 
                        fontWeight: '700' 
                      }} 
                      onClick={() => { handleRemoteEmergencyWipe(); setShowMobileMenu(false); }}
                    >
                      <Trash2 size={18} />
                      <span style={{ fontSize: '14px', fontFamily: '"Inter", sans-serif' }}>💥 Burn All (Remote Wipe)</span>
                    </div>

                    <div style={{ height: '1px', backgroundColor: '#1e293b', margin: '4px 0' }} />

                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: '#ec4899', borderRadius: '6px' }} onClick={() => { setShowVirtualTouch(true); setShowMobileMenu(false); }}>
                      <Heart size={18} fill="#ec4899" />
                      <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>Virtual Touch & Heart</span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: '#ef4444', borderRadius: '6px' }} onClick={() => { setShowWatchTogether(true); setShowMobileMenu(false); }}>
                      <YoutubeIcon size={18} />
                      <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>Watch Together (YouTube)</span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: '#c084fc', borderRadius: '6px' }} onClick={() => { setShowCoupleVault(true); setShowMobileMenu(false); }}>
                      <Lock size={18} />
                      <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>Couple Vault & Notes</span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: isWhisperMode ? '#34d399' : '#94A3B8', borderRadius: '6px', backgroundColor: isWhisperMode ? 'rgba(52, 211, 153, 0.1)' : 'transparent' }} onClick={() => { const next = !isWhisperMode; setIsWhisperMode(next); useVoiceCallStore.getState().setWhisperMode(next); setShowMobileMenu(false); }}>
                      {isWhisperMode ? <Volume2 size={18} /> : <VolumeX size={18} />}
                      <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>Whisper Mode ({isWhisperMode ? 'ON' : 'OFF'})</span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: '#10B981', borderRadius: '6px', transition: 'background-color 0.2s' }} onClick={() => { setShowBioSettings(true); setShowMobileMenu(false); }}>
                      <Shield size={18} />
                      <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>EyeGuard Bio Security</span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: '#60A5FA', borderRadius: '6px', transition: 'background-color 0.2s' }} onClick={() => { setShowKeySyncModal(true); setShowMobileMenu(false); }}>
                      <KeyRound size={18} />
                      <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>Sync Device Keys (PC ↔ Phone)</span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: showSearchInput ? '#2563EB' : '#94A3B8', borderRadius: '6px', transition: 'background-color 0.2s', backgroundColor: showSearchInput ? '#1E293B' : 'transparent' }} onClick={() => { setShowSearchInput(!showSearchInput); setShowMobileMenu(false); }}>
                      <Search size={18} />
                      <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>Search Chat</span>
                    </div>
                    
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: '#94A3B8', borderRadius: '6px', transition: 'background-color 0.2s' }} onClick={() => setShowMobileMenu(false)}>
                      <BarChart3 size={18} />
                      <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>Analytics</span>
                    </div>
                    
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: '#94A3B8', borderRadius: '6px', transition: 'background-color 0.2s' }} onClick={() => setShowMobileMenu(false)}>
                      <Settings size={18} />
                      <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>Settings</span>
                    </div>
                    
                    {user?.role === 'ADMIN' && (
                      <>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: '#10B981', borderRadius: '6px', transition: 'background-color 0.2s' }} onClick={() => { setShowTeamModal(true); setShowMobileMenu(false); }}>
                          <Plus size={18} />
                          <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>New/Add</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: '#8B5CF6', borderRadius: '6px', transition: 'background-color 0.2s' }} onClick={() => { handleRecoverMessages(); setShowMobileMenu(false); }}>
                          <RefreshCcw size={18} />
                          <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>Recover Missing Messages</span>
                        </div>
                      </>
                    )}
                    
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', cursor: 'pointer', color: '#3B82F6', borderRadius: '6px', transition: 'background-color 0.2s' }} onClick={() => { setShowActivityModal(true); setShowMobileMenu(false); }}>
                      <UserCircle size={18} />
                      <span style={{ fontSize: '14px', fontWeight: '500', fontFamily: '"Inter", sans-serif' }}>Profile</span>
                    </div>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="desktop-header-menu" style={{ display: 'flex', gap: '6px', color: '#94A3B8', alignItems: 'center' }}>
              {/* Watch Together (YouTube Sync) */}
              <span
                onClick={() => setShowWatchTogether(true)}
                className="icon-btn"
                title="Watch Together (YouTube Sync)"
                style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ef4444' }}
              >
                <YoutubeIcon size={18} />
              </span>

              {/* Live Virtual Touch */}
              <span
                onClick={() => setShowVirtualTouch(true)}
                className="icon-btn"
                title="Live Virtual Touch & Heartbeat Sync"
                style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ec4899' }}
              >
                <Heart size={18} fill="#ec4899" />
              </span>

              {/* Secret Couple Vault */}
              <span
                onClick={() => setShowCoupleVault(true)}
                className="icon-btn"
                title="Secret Couple Vault & Anniversary Countdown"
                style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#c084fc' }}
              >
                <Lock size={18} />
              </span>

              {/* Flame Burn Timer */}
              <span
                onClick={() => setShowBurnTimerModal(true)}
                className="icon-btn"
                title={selfDestructTimer > 0 ? `Flame Burn Timer Active: ${selfDestructTimer}s` : "Set Burn Timer (Flame 🔥)"}
                style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: selfDestructTimer > 0 ? '#f97316' : '#94a3b8', background: selfDestructTimer > 0 ? 'rgba(249, 115, 22, 0.15)' : 'transparent' }}
              >
                <Flame size={18} />
              </span>

              {/* Whisper Mode Toggle */}
              <span
                onClick={() => {
                  const next = !isWhisperMode;
                  setIsWhisperMode(next);
                  useVoiceCallStore.getState().setWhisperMode(next);
                }}
                className="icon-btn"
                title={isWhisperMode ? "Whisper Mode ON (High Gain Mic for soft whispering)" : "Whisper Mode OFF"}
                style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: isWhisperMode ? '#34d399' : '#64748B' }}
              >
                {isWhisperMode ? <Volume2 size={18} /> : <VolumeX size={18} />}
              </span>

              <EyeGuardMonitor 
                onOpenSettings={() => setShowBioSettings(true)} 
                onOpenEnroll={() => setShowBioEnroll(true)} 
              />
              <VideoCallButton 
                receiverId={callTarget?._id || callTarget || 'unknown'} 
                receiverName={callTarget?.name || (callTarget?.email ? callTarget.email.split('@')[0] : 'Teammate')} 
                receiverAvatar={callTarget?.profilePicture || ''}
                receiverEmail={callTarget?.email || ''}
              />
              <VoiceCallButton 
                receiverId={callTarget?._id || callTarget || 'unknown'} 
                receiverName={callTarget?.name || (callTarget?.email ? callTarget.email.split('@')[0] : 'Teammate')} 
                receiverAvatar={callTarget?.profilePicture || ''}
                receiverEmail={callTarget?.email || ''}
              />
              <span onClick={() => { setShowSearchInput(!showSearchInput); if (!showSearchInput) setSearchQuery(''); }} className="icon-btn" title="Search" style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s', color: showSearchInput ? '#2563EB' : '#94A3B8', backgroundColor: showSearchInput ? '#1E293B' : 'transparent' }} onMouseEnter={e => e.currentTarget.style.backgroundColor = '#1E293B'} onMouseLeave={e => e.currentTarget.style.backgroundColor = showSearchInput ? '#1E293B' : 'transparent'}>
                <Search size={18} />
              </span>
              <span className="icon-btn" title="Analytics" style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s' }} onMouseEnter={e => e.currentTarget.style.backgroundColor = '#111827'} onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}>
                <BarChart3 size={18} />
              </span>
              <span className="icon-btn" title="Settings" style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s' }} onMouseEnter={e => e.currentTarget.style.backgroundColor = '#111827'} onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}>
                <Settings size={18} />
              </span>
              {user?.role === 'ADMIN' && (
                <>
                  <span className="icon-btn" style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s', color: '#10B981' }} onClick={() => setShowTeamModal(true)} title="Manage Team" onMouseEnter={e => e.currentTarget.style.backgroundColor = 'rgba(16, 185, 129, 0.1)'} onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}>
                    <Plus size={18} />
                  </span>
                  <span className="icon-btn" style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s', color: '#8B5CF6' }} onClick={handleRecoverMessages} title="Recover Recent Messages" onMouseEnter={e => e.currentTarget.style.backgroundColor = 'rgba(139, 92, 246, 0.1)'} onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}>
                    <RefreshCcw size={18} />
                  </span>
                </>
              )}
              <span className="icon-btn" style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s', color: '#EF4444' }} onClick={handleRemoteEmergencyWipe} title="💥 Remote Emergency Wipe (Burn All Chats)" onMouseEnter={e => e.currentTarget.style.backgroundColor = 'rgba(239, 68, 68, 0.2)'} onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}>
                <Trash2 size={18} />
              </span>
              <span className="icon-btn" style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s', color: '#60A5FA' }} onClick={() => setShowKeySyncModal(true)} title="Sync Device Keys (PC ↔ Phone)" onMouseEnter={e => e.currentTarget.style.backgroundColor = 'rgba(96, 165, 250, 0.1)'} onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}>
                <KeyRound size={18} />
              </span>
              <span className="icon-btn" style={{ padding: '8px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s', color: '#3B82F6' }} onClick={() => setShowActivityModal(true)} title="Activity" onMouseEnter={e => e.currentTarget.style.backgroundColor = 'rgba(59, 130, 246, 0.1)'} onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}>
                <UserCircle size={18} />
              </span>
            </div>
          )}
        </div>

        {permission === 'default' && (
          <div style={{ padding: '12px 16px', backgroundColor: 'rgba(37, 211, 102, 0.1)', color: '#25D366', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, borderBottom: '1px solid #1e293b' }}>
            <span style={{ fontSize: '13px', flex: 1, marginRight: '12px' }}>Enable notifications to receive new encrypted messages even when the app is closed.</span>
            <button onClick={handleEnablePush} style={{ backgroundColor: '#25D366', color: '#000', padding: '6px 12px', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: '600', fontSize: '12px', flexShrink: 0 }}>Enable</button>
          </div>
        )}

        {/* Local Search Input Area */}
        {showSearchInput && (
            <div className="animate-fade-in" style={{ padding: '12px 24px', backgroundColor: '#0B1120', borderBottom: '1px solid #1E293B', display: 'flex', gap: '8px', alignItems: 'center' }}>
                <div style={{ flex: 1, position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <Search size={16} color="#64748B" style={{ position: 'absolute', left: '12px' }} />
                    <input 
                        autoFocus
                        type="text" 
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search locally decrypted chat history..."
                        style={{ width: '100%', padding: '10px 16px 10px 36px', borderRadius: '8px', backgroundColor: '#0F172A', border: '1px solid #334155', color: '#F8FAFC', fontSize: '14px', outline: 'none' }}
                    />
                    {searchQuery && <X size={16} color="#94A3B8" onClick={() => setSearchQuery('')} style={{ position: 'absolute', right: '12px', cursor: 'pointer' }} />}
                </div>
                <span onClick={() => { setShowSearchInput(false); setSearchQuery(''); }} style={{ color: '#2563EB', fontSize: '13px', cursor: 'pointer', padding: '0 8px', fontWeight: '500' }}>Cancel</span>
            </div>
        )}

            {/* Messages Wrapper (supports Sticky Date Header & Floating Scroll-to-Bottom Button) */}
            <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            
              {/* Floating Sticky Date Pill */}
              {showStickyDate && stickyDateLabel && (
                <div
                  style={{
                    position: 'absolute',
                    top: '10px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    zIndex: 35,
                    pointerEvents: 'none',
                    backgroundColor: 'rgba(15, 23, 42, 0.92)',
                    backdropFilter: 'blur(8px)',
                    color: '#E2E8F0',
                    fontSize: '12px',
                    fontWeight: '600',
                    padding: '5px 14px',
                    borderRadius: '999px',
                    border: '1px solid rgba(51, 65, 85, 0.9)',
                    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
                    fontFamily: '"Inter", sans-serif',
                    letterSpacing: '0.2px',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {stickyDateLabel}
                </div>
              )}

            {/* Messages */}
            <div ref={messagesContainerRef} className="chat-messages" onScroll={(e) => {
                if (activeMenuMsgId) setActiveMenuMsgId(null);
                
                const scrollContainer = e.currentTarget;
                const { scrollTop, scrollHeight, clientHeight } = scrollContainer;
                const distanceFromBottom = scrollHeight - scrollTop - clientHeight;
                const isUp = distanceFromBottom > 100;
                const isNearBottom = distanceFromBottom <= 80;
                
                isNearBottomRef.current = isNearBottom;
                if (isUp !== isScrolledUpRef.current) {
                    isScrolledUpRef.current = isUp;
                    setShowScrollArrow(isUp);
                }
                
                if (isNearBottom && unreadScrollCount > 0) {
                    setUnreadScrollCount(0);
                }

                updateStickyDate();

                if (scrollTop < 600 && hasMoreHistoryRef.current) {
                    const store = useChatStore.getState();
                    if (!store.isMessagesLoading && !store.isMoreMessagesLoading) {
                        const previousScrollHeight = scrollHeight;
                        const previousScrollTop = scrollTop;
                        store.loadMoreProjectMessages(projectId).then((res) => {
                            if (res && res.hasMore === false) {
                                hasMoreHistoryRef.current = false;
                            }
                            requestAnimationFrame(() => {
                                requestAnimationFrame(() => {
                                    if (!scrollContainer) return;
                                    const newHeight = scrollContainer.scrollHeight;
                                    if (newHeight > previousScrollHeight) {
                                        scrollContainer.scrollTop = previousScrollTop + (newHeight - previousScrollHeight);
                                    }
                                    updateStickyDate();
                                });
                            });
                        });
                    }
                }
            }} style={{ flex: 1, minHeight: 0, padding: `24px 32px ${(showEmojiPicker || reactionMsgId) ? 400 : 24}px 32px`, overflowY: 'auto', overflowX: 'hidden', width: '100%', maxWidth: '100%', minWidth: 0, boxSizing: 'border-box', WebkitOverflowScrolling: 'touch' }}>
              
              {isMoreMessagesLoading && (
                  <div style={{ textAlign: 'center', padding: '12px 0', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px', color: '#94A3B8', fontSize: '13px' }}>
                      <div style={{ width: '16px', height: '16px', border: '2px solid rgba(255,255,255,0.1)', borderTopColor: '#3B82F6', borderRadius: '50%', animation: 'spin 1s linear infinite' }}></div>
                      Loading older messages...
                      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
                  </div>
              )}

              {renderedMessages}
              <div ref={messagesEndRef} />
            </div>

            {/* WHATSAPP-STYLE SCROLL TO BOTTOM BADGE */}
            {showScrollArrow && (
                <div 
                    onClick={() => {
                        shouldForceScrollBottomRef.current = true;
                        isNearBottomRef.current = true;
                        isScrolledUpRef.current = false;
                        setShowScrollArrow(false);
                        setUnreadScrollCount(0);
                        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
                    }}
                    title="Scroll to bottom"
                    style={{
                        position: 'absolute',
                        bottom: '16px',
                        right: '20px',
                        width: '42px',
                        height: '42px',
                        backgroundColor: '#1E293B',
                        borderRadius: '50%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
                        zIndex: 40,
                        border: '1px solid #334155',
                        color: '#94A3B8',
                        transition: 'all 0.2s'
                    }}
                >
                    <ChevronDown size={24} />
                    {unreadScrollCount > 0 && (
                        <div style={{
                            position: 'absolute',
                            top: '-6px',
                            right: '-6px',
                            backgroundColor: '#25D366',
                            color: '#000',
                            fontSize: '11px',
                            fontWeight: 'bold',
                            minWidth: '20px',
                            height: '20px',
                            padding: '0 4px',
                            borderRadius: '999px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            boxShadow: '0 2px 4px rgba(0,0,0,0.2)'
                        }}>
                            {unreadScrollCount}
                        </div>
                    )}
                </div>
            )}
            </div>

            {/* Typing Indicator */}
            {typingUsers.size > 0 && (
                <div className="animate-fade-in" style={{ padding: '0 32px 10px 32px', fontSize: '13px', color: '#94A3B8', fontStyle: 'italic', display: 'flex', alignItems: 'center', gap: '6px' }}>
                     <div style={{ display: 'flex', gap: '3px' }}>
                          <span style={{ display: 'inline-block', width: '4px', height: '4px', backgroundColor: '#94A3B8', borderRadius: '50%', animation: 'typingBounce 1.4s infinite ease-in-out both', animationDelay: '-0.32s' }}></span>
                          <span style={{ display: 'inline-block', width: '4px', height: '4px', backgroundColor: '#94A3B8', borderRadius: '50%', animation: 'typingBounce 1.4s infinite ease-in-out both', animationDelay: '-0.16s' }}></span>
                          <span style={{ display: 'inline-block', width: '4px', height: '4px', backgroundColor: '#94A3B8', borderRadius: '50%', animation: 'typingBounce 1.4s infinite ease-in-out both' }}></span>
                     </div>
                     {Array.from(typingUsers.values()).join(', ')} is typing...
                     <style>{`@keyframes typingBounce { 0%, 80%, 100% { transform: scale(0); opacity: 0.5; } 40% { transform: scale(1); opacity: 1; } }`}</style>
                </div>
            )}

            {/* Input Area */}
            <div className="chat-input-wrapper" style={{ flexShrink: 0, padding: '0 32px', paddingBottom: 'max(24px, env(safe-area-inset-bottom, 24px))', paddingTop: '10px', backgroundColor: '#0B1120' }}>
              
              {/* Pre-input States (Editing/Replying) */}
              {editingMessage ? (
                <div className="animate-fade-in" style={{ backgroundColor: '#111827', padding: '12px 20px', borderRadius: '16px 16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderLeft: '4px solid #10B981', borderTop: '1px solid #243044', borderRight: '1px solid #243044' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minWidth: 0 }}>
                    <span style={{ fontSize: '13px', fontWeight: '600', color: '#10B981', fontFamily: '"Inter", sans-serif', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Pencil size={14}/> Editing Message
                    </span>
                    <span style={{ fontSize: '13px', color: '#94A3B8', whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'anywhere', maxHeight: '40px', overflow: 'hidden', flex: 1, minWidth: 0, fontFamily: '"Inter", sans-serif' }}>
                      {editingMessage.content}
                    </span>
                  </div>
                  <X size={18} onClick={handleCancelEdit} style={{ color: '#94A3B8', cursor: 'pointer' }} />
                </div>
              ) : replyingTo ? (() => {
                  const replyPreviewSenderId = typeof replyingTo.senderId === 'object' ? replyingTo.senderId?._id : replyingTo.senderId;
                  let replyPreviewDisplay = 'Teammate';
                  if (user?._id && replyPreviewSenderId === user._id) {
                    replyPreviewDisplay = 'yourself';
                  } else if (currentProject) {
                    const matchedMember = [currentProject.admin, ...(currentProject.collaborators || [])].find(m => m && m._id === replyPreviewSenderId);
                    if (matchedMember) replyPreviewDisplay = matchedMember.name || matchedMember.email?.split('@')[0] || 'Teammate';
                  }
                  
                  return (
                <div className="animate-fade-in" style={{ backgroundColor: '#111827', padding: '12px 20px', borderRadius: '16px 16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderLeft: '4px solid #2563EB', borderTop: '1px solid #243044', borderRight: '1px solid #243044' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', overflow: 'hidden', flex: 1, minWidth: 0 }}>
                    <span style={{ fontSize: '13px', fontWeight: '600', color: '#3B82F6', fontFamily: '"Inter", sans-serif' }}>
                      Replying to {replyPreviewDisplay}
                    </span>
                    <span style={{ fontSize: '13px', color: '#94A3B8', whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'anywhere', maxHeight: '40px', overflow: 'hidden', flex: 1, minWidth: 0, fontFamily: '"Inter", sans-serif', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      {replyingTo.messageType === 'IMAGE' && <ImageIcon size={12} />}
                      {replyingTo.messageType === 'VIDEO' && <VideoIcon size={12} />}
                      {replyingTo.messageType === 'IMAGE' ? 'Photo' : replyingTo.messageType === 'VIDEO' ? 'Video' : replyingTo.text}
                    </span>
                  </div>
                  <X size={18} onClick={() => setReplyingTo(null)} style={{ color: '#94A3B8', cursor: 'pointer', flexShrink: 0, paddingLeft: '8px' }} />
                </div>
                );
              })() : null}
              
              {/* Image Preview State */}
              {pendingImage && (
                  <div className="animate-fade-in" style={{ backgroundColor: '#111827', padding: '12px 20px', borderRadius: replyingTo || editingMessage ? '0' : '16px 16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderTop: '1px solid #243044', borderRight: '1px solid #243044', borderLeft: '1px solid #243044' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          <span style={{ fontSize: '13px', fontWeight: '600', color: '#94A3B8', fontFamily: '"Inter", sans-serif' }}>
                              Image Attachment
                          </span>
                          <img src={pendingImage} style={{ height: '80px', borderRadius: '8px', objectFit: 'cover', border: '1px solid #243044' }} alt="Preview" />
                          <button
                              type="button"
                              onClick={() => setIsViewOnceMedia(!isViewOnceMedia)}
                              style={{
                                  background: isViewOnceMedia ? 'rgba(236, 72, 153, 0.25)' : 'rgba(255,255,255,0.06)',
                                  border: isViewOnceMedia ? '1px solid #ec4899' : '1px solid #334155',
                                  color: isViewOnceMedia ? '#f472b6' : '#94A3B8',
                                  borderRadius: '20px',
                                  padding: '4px 10px',
                                  fontSize: '12px',
                                  fontWeight: '600',
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '5px',
                                  alignSelf: 'flex-start'
                              }}
                          >
                              <span style={{ fontWeight: 'bold' }}>①</span> {isViewOnceMedia ? 'View Once (5s Burn) ON' : 'View Once OFF'}
                          </button>
                      </div>
                      <X size={18} onClick={() => { setPendingImage(null); setIsViewOnceMedia(false); updateSendButtonStyles(''); if (fileInputRef.current) fileInputRef.current.value = ''; }} style={{ color: '#94A3B8', cursor: 'pointer', marginTop: '4px' }} />
                  </div>
              )}

              {/* Video Preview State */}
              {pendingVideo && (
                  <div className="animate-fade-in" style={{ backgroundColor: '#111827', padding: '12px 20px', borderRadius: replyingTo || editingMessage ? '0' : '16px 16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderTop: '1px solid #243044', borderRight: '1px solid #243044', borderLeft: '1px solid #243044' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                          <video src={pendingVideo} style={{ height: '70px', width: '100px', borderRadius: '8px', objectFit: 'cover', border: '1px solid #243044', backgroundColor: '#000' }} />
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                              <span style={{ fontSize: '13px', fontWeight: '600', color: '#10B981', fontFamily: '"Inter", sans-serif', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                  <VideoIcon size={14} /> Video Attachment
                              </span>
                              <span style={{ fontSize: '12px', color: '#94A3B8', fontFamily: '"Inter", sans-serif' }}>
                                  {videoInfo?.name || 'Selected video'} ({videoInfo?.size || 'Encrypted'})
                              </span>
                              <button
                                  type="button"
                                  onClick={() => setIsViewOnceMedia(!isViewOnceMedia)}
                                  style={{
                                      background: isViewOnceMedia ? 'rgba(236, 72, 153, 0.25)' : 'rgba(255,255,255,0.06)',
                                      border: isViewOnceMedia ? '1px solid #ec4899' : '1px solid #334155',
                                      color: isViewOnceMedia ? '#f472b6' : '#94A3B8',
                                      borderRadius: '20px',
                                      padding: '3px 8px',
                                      fontSize: '11px',
                                      fontWeight: '600',
                                      cursor: 'pointer',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                      alignSelf: 'flex-start'
                                  }}
                              >
                                  <span style={{ fontWeight: 'bold' }}>①</span> {isViewOnceMedia ? 'View Once (5s Burn) ON' : 'View Once OFF'}
                              </button>
                          </div>
                      </div>
                      <X size={18} onClick={() => { setPendingVideo(null); setVideoInfo(null); setIsViewOnceMedia(false); updateSendButtonStyles(''); if (videoInputRef.current) videoInputRef.current.value = ''; }} style={{ color: '#94A3B8', cursor: 'pointer', marginTop: '4px' }} />
                  </div>
              )}

              {/* Active Burn Timer Notification Pill */}
              {selfDestructTimer > 0 && (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 12px', marginBottom: '8px', backgroundColor: 'rgba(249, 115, 22, 0.15)', border: '1px solid rgba(249, 115, 22, 0.35)', borderRadius: '16px', fontSize: '11.5px', color: '#f97316', fontWeight: '600' }}>
                  <span>🔥 Burn Timer: {selfDestructTimer >= 3600 ? `${Math.round(selfDestructTimer/3600)}h` : selfDestructTimer >= 60 ? `${Math.round(selfDestructTimer/60)}m` : `${selfDestructTimer}s`} active</span>
                  <X size={13} style={{ cursor: 'pointer', opacity: 0.8 }} onClick={() => setSelfDestructTimer(0)} title="Turn off Burn Timer" />
                </div>
              )}

              <div style={{ position: 'relative' }}>
                  {(showEmojiPicker || reactionMsgId) && (
                      <SafeEmojiPicker
                          onClose={() => {
                              setShowEmojiPicker(false);
                              setReactionMsgId(null);
                          }}
                          onEmojiSelect={(e) => {
                              const emojiChar = e?.emoji;
                              if (!emojiChar) return;
                              if (reactionMsgId) {
                                  if (socket && user?._id) {
                                      socket.emit("project_message_reaction", { messageId: reactionMsgId, userId: user._id, reaction: emojiChar, projectId });
                                  }
                                  setReactionMsgId(null);
                              } else if (textareaRef.current) {
                                  const start = textareaRef.current.selectionStart ?? (textareaRef.current.value?.length || 0);
                                  const end = textareaRef.current.selectionEnd ?? start;
                                  const text = textareaRef.current.value ?? inputText ?? '';
                                  const newText = text.substring(0, start) + emojiChar + text.substring(end);
                                  textareaRef.current.value = newText;
                                  try {
                                      textareaRef.current.selectionStart = textareaRef.current.selectionEnd = start + emojiChar.length;
                                  } catch (selErr) {}
                                  updateSendButtonStyles(newText);
                              } else {
                                  updateSendButtonStyles((inputText || '') + emojiChar);
                              }
                          }}
                      />
                  )}
                  <div style={{ backgroundColor: '#111827', display: 'flex', gap: '16px', alignItems: 'center', padding: '12px 16px', borderRadius: replyingTo || editingMessage || pendingImage || pendingVideo ? '0 0 16px 16px' : '100px', border: '1px solid #243044', boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)', transition: 'all 0.2s' }}>
                    <span className="icon-btn" onClick={() => setShowEmojiPicker(!showEmojiPicker)} title="Add Emoji" style={{ color: showEmojiPicker ? '#2563EB' : '#64748B', cursor: 'pointer', padding: '6px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s' }} onMouseEnter={e => { e.currentTarget.style.backgroundColor = '#1E293B'; e.currentTarget.style.color = '#94A3B8'; }} onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = showEmojiPicker ? '#2563EB' : '#64748B'; }}>
                      <Smile size={20} />
                    </span>
                    <input type="file" accept="image/*" ref={fileInputRef} onChange={handleImageSelect} style={{ display: 'none' }} />
                    <span className="icon-btn" onClick={() => fileInputRef.current?.click()} title="Send Image" style={{ color: '#64748B', cursor: 'pointer', padding: '6px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s' }} onMouseEnter={e => { e.currentTarget.style.backgroundColor = '#1E293B'; e.currentTarget.style.color = '#94A3B8'; }} onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = '#64748B'; }}>
                      <ImageIcon size={20} />
                    </span>
                    <input type="file" accept="video/mp4,video/webm,video/ogg,video/quicktime,video/*" ref={videoInputRef} onChange={handleVideoSelect} style={{ display: 'none' }} />
                    <span className="icon-btn" onClick={() => videoInputRef.current?.click()} title="Send Video" style={{ color: '#64748B', cursor: 'pointer', padding: '6px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s' }} onMouseEnter={e => { e.currentTarget.style.backgroundColor = '#1E293B'; e.currentTarget.style.color = '#94A3B8'; }} onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = '#64748B'; }}>
                      <VideoIcon size={20} />
                    </span>
                    <textarea 
                  ref={textareaRef}
                  value={inputText}
                  onChange={(e) => {
                      setInputText(e.target.value);
                      handleTyping(e);
                  }}
                  onInput={(e) => {
                      setInputText(e.target.value);
                  }}
                  placeholder={editingMessage ? "Edit message..." : "Message the collaborative space..."} 
                  onKeyDown={(e) => {
                     if (e.key === 'Escape' && editingMessage) {
                         e.preventDefault();
                         handleCancelEdit();
                         return;
                     }
                     if (e.key === 'Enter' && !e.shiftKey) {
                         e.preventDefault();
                         handleSend(e);
                     }
                  }}
                  style={{ 
                    flex: 1, 
                    backgroundColor: 'transparent', 
                    border: 'none', 
                    color: '#F8FAFC',
                    fontSize: '15px', 
                    fontFamily: '"Inter", sans-serif',
                    outline: 'none',
                    padding: '8px 0',
                    resize: 'none',
                    maxHeight: isMobile ? '120px' : '160px',
                    overflowY: 'auto'
                  }} 
                />
                <button 
                  id="chat-send-btn" 
                  type="button" 
                  disabled={(!inputText.trim() && !pendingImage && !pendingVideo) || isSending}
                  onClick={handleSend} 
                  title={editingMessage ? "Save edit (Enter)" : "Send (Enter)"}
                  style={{ 
                    backgroundColor: editingMessage 
                      ? (inputText.trim() ? '#10B981' : '#1E293B') 
                      : ((inputText.trim() || pendingImage || pendingVideo) ? '#2563EB' : '#1E293B'), 
                    color: (inputText.trim() || pendingImage || pendingVideo) ? '#FFFFFF' : '#64748B', 
                    border: 'none', 
                    width: '40px', 
                    height: '40px', 
                    borderRadius: '50%',
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                    cursor: (inputText.trim() || pendingImage || pendingVideo) && !isSending ? 'pointer' : 'default',
                    transition: 'all 0.15s ease',
                    boxShadow: editingMessage 
                      ? (inputText.trim() ? '0 2px 10px rgba(16, 185, 129, 0.4)' : 'none')
                      : ((inputText.trim() || pendingImage || pendingVideo) ? '0 2px 10px rgba(37, 99, 235, 0.4)' : 'none')
                  }}
                >
                  {editingMessage ? (
                    <Check size={20} strokeWidth={2.5} />
                  ) : (
                    <SendIcon size={18} style={{ marginLeft: '2px' }} />
                  )}
                </button>
              </div>
              </div>
            </div>
          </div>

      {/* TEAM MODAL OVERLAY */}
      {showTeamModal && (
        <SafeErrorBoundary onClose={() => setShowTeamModal(false)}>
          <TeamModal onClose={() => setShowTeamModal(false)} />
        </SafeErrorBoundary>
      )}
      
      {/* ACTIVITY MODAL OVERLAY */}
      {showActivityModal && (
        <SafeErrorBoundary onClose={() => setShowActivityModal(false)}>
          <ActiveMembersModal onClose={() => setShowActivityModal(false)} project={currentProject} />
        </SafeErrorBoundary>
      )}

      {showKeySyncModal && (
        <SafeErrorBoundary onClose={() => setShowKeySyncModal(false)}>
          <DeviceKeySyncModal isOpen={showKeySyncModal} onClose={() => setShowKeySyncModal(false)} />
        </SafeErrorBoundary>
      )}
      
      {/* IMAGE ZOOM LIGHTBOX WITH PINCH/ZOOM AND GALLERY SAVE */}
      {showImageLightbox && (
          <ImageZoomModal 
              src={showImageLightbox} 
              onClose={() => setShowImageLightbox(null)} 
          />
      )}

      {/* VIDEO LIGHTBOX OVERLAY */}
      {showVideoLightbox && (
          <div style={{ position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh', backgroundColor: 'rgba(0,0,0,0.94)', zIndex: 99999, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', padding: '20px' }}>
              <div style={{ position: 'absolute', top: '20px', right: '24px', display: 'flex', alignItems: 'center', gap: '12px', zIndex: 100000 }}>
                  <button 
                      onClick={() => downloadMediaFile(showVideoLightbox, 'VIDEO')}
                      title="Save to Gallery / Downloads"
                      style={{ background: '#10B981', border: 'none', color: '#FFFFFF', padding: '6px 16px', borderRadius: '20px', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '13px', fontWeight: '600', boxShadow: '0 2px 10px rgba(16, 185, 129, 0.4)' }}
                  >
                      <Download size={16} /> Save Video
                  </button>
                  <button 
                      onClick={() => setShowVideoLightbox(null)}
                      title="Close (Esc)"
                      style={{ background: 'rgba(239, 68, 68, 0.2)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#EF4444', width: '38px', height: '38px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
                  >
                      <X size={20} />
                  </button>
              </div>
              <video 
                  src={showVideoLightbox} 
                  controls 
                  autoPlay 
                  playsInline
                  style={{ maxWidth: '92vw', maxHeight: '82vh', borderRadius: '12px', boxShadow: '0 8px 30px rgba(0,0,0,0.8)' }} 
              />
          </div>
      )}
      {/* Mobile Bottom Action Sheet Portal */}
      {isMobile && activeMenuMsgId && createPortal((
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 99999, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', animation: 'fadeIn 0.2s forwards' }}>
            <style>{`
              @keyframes slideUp { from { transform: translateY(100%); } to { transform: translateY(0); } }
              @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
            `}</style>
            <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.4)' }} onPointerDown={(e) => { e.stopPropagation(); setActiveMenuMsgId(null); }} />
            <div style={{ position: 'relative', backgroundColor: '#1E293B', borderTopLeftRadius: '24px', borderTopRightRadius: '24px', padding: '16px', paddingBottom: 'max(24px, env(safe-area-inset-bottom, 24px))', display: 'flex', flexDirection: 'column', gap: '4px', zIndex: 100000, boxShadow: '0 -4px 25px rgba(0,0,0,0.5)', animation: 'slideUp 0.2s cubic-bezier(0.2, 0.8, 0.2, 1) forwards' }}>
                <div style={{ width: '40px', height: '4px', backgroundColor: '#334155', borderRadius: '4px', margin: '0 auto 16px auto' }} />
                
                {(() => {
                   const activeMsg = messages.find(m => m._id === activeMenuMsgId);
                   if (!activeMsg) return null;
                   const senderId = typeof activeMsg.sender === 'object' ? activeMsg.sender?._id : activeMsg.sender;
                   const isMine = user?._id ? senderId === user._id : false;

                   const Item = ({ icon: Icon, label, color = '#F8FAFC', action }) => (
                       <div onPointerDown={(e) => { e.stopPropagation(); setActiveMenuMsgId(null); action(); }} style={{ padding: '16px', display: 'flex', alignItems: 'center', gap: '16px', fontSize: '16px', color, borderRadius: '12px', cursor: 'pointer', userSelect: 'none' }} onTouchStart={(e) => e.currentTarget.style.backgroundColor='rgba(255,255,255,0.05)'} onTouchEnd={(e) => e.currentTarget.style.backgroundColor='transparent'} onTouchCancel={(e) => e.currentTarget.style.backgroundColor='transparent'}>
                           <Icon size={22} style={{ color: color === '#F8FAFC' ? '#94A3B8' : color }} />
                           {label}
                       </div>
                   );

                   return (
                       <>
                         {/* QUICK REACTIONS STRIP */}
                         <div style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 16px', marginBottom: '8px', backgroundColor: '#0F172A', borderRadius: '20px', userSelect: 'none' }}>
                             {['👍', '❤️', '😂', '😮', '😢', '🙏'].map(emoji => (
                                 <div key={emoji} onClick={(e) => { 
                                      e.stopPropagation();
                                      if (socket && user?._id && activeMsg?._id) {
                                        socket.emit("project_message_reaction", { messageId: activeMsg._id, userId: user._id, reaction: emoji, projectId });
                                      }
                                      setActiveMenuMsgId(null);
                                 }} style={{ fontSize: '26px', cursor: 'pointer', transform: 'scale(1)', transition: 'transform 0.1s' }} onTouchStart={e => e.currentTarget.style.transform='scale(1.2)'} onTouchEnd={e => e.currentTarget.style.transform='scale(1)'} onTouchCancel={e => e.currentTarget.style.transform='scale(1)'}>
                                     {emoji}
                                 </div>
                             ))}
                             <div onClick={(e) => { e.stopPropagation(); if (activeMsg?._id) setReactionMsgId(activeMsg._id); setActiveMenuMsgId(null); }} style={{ fontSize: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '38px', height: '38px', backgroundColor: '#334155', borderRadius: '50%', cursor: 'pointer', color: '#F8FAFC' }} onTouchStart={e => e.currentTarget.style.backgroundColor='#475569'} onTouchEnd={e => e.currentTarget.style.backgroundColor='#334155'}>
                                 <Plus size={20} />
                             </div>
                         </div>

                         <Item icon={Smile} label="More Reactions" action={() => setReactionMsgId(reactionMsgId === activeMsg._id ? null : activeMsg._id)} />
                         {!activeMsg.deleted && <Item icon={Reply} label="Reply" action={() => setReplyingTo({ id: activeMsg._id || activeMsg.id, senderId: typeof activeMsg.sender === 'object' ? (activeMsg.sender?._id || activeMsg.sender?.id) : activeMsg.sender, text: activeMsg.content || activeMsg.text, messageType: activeMsg.messageType, deleted: activeMsg.deleted })} />}
                         {isMine && !activeMsg.deleted && activeMsg.messageType === 'TEXT' && <Item icon={Pencil} label="Edit" action={() => handleStartEdit(activeMsg)} />}
                         {!activeMsg.deleted && <Item icon={Trash2} label="Delete for me" action={() => { deleteMessageLocally(activeMsg._id); }} />}
                         {isMine && !activeMsg.deleted && <Item icon={Trash2} color="#EF4444" label="Delete for everyone" action={() => { if(user?._id && socket && window.confirm('Delete message for everyone?')) socket.emit("delete_project_message", { messageId: activeMsg._id, senderId: user._id, projectId }); }} />}
                       </>
                   );
                })()}
            </div>
        </div>
      ), document.body)}
      
      {/* MOBILE EXIT MODAL */}
      {showExitModal && (
          <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', zIndex: 1000000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div className="animate-fade-in" style={{ backgroundColor: '#1E293B', padding: '24px', borderRadius: '16px', width: '320px', maxWidth: '90vw', border: '1px solid #334155', boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.5)' }}>
                  <h3 style={{ color: '#F8FAFC', margin: 0, marginBottom: '8px', fontSize: '18px', fontFamily: '"Inter", sans-serif' }}>Leave Chat?</h3>
                  <p style={{ color: '#94A3B8', fontSize: '14px', fontFamily: '"Inter", sans-serif', lineHeight: '1.5', margin: 0 }}>Are you sure you want to leave this chat?</p>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '24px' }}>
                      <button onClick={() => setShowExitModal(false)} style={{ padding: '8px 16px', color: '#94A3B8', background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '14px', fontWeight: '500' }}>Cancel</button>
                      <button onClick={() => { 
                          setShowExitModal(false); 
                          window.history.go(-2); 
                      }} style={{ padding: '8px 16px', background: '#EF4444', color: 'white', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '14px', fontWeight: '500' }}>Leave</button>
                  </div>
              </div>
          </div>
      )}

      {/* VOICE & VIDEO CALL UI is now globally mounted in App.jsx */}

      {/* FACE BIOMETRICS & COUPLE ANTI-SNATCH PROTECTION */}
      <AntiSnatchLockModal />
      <FaceEnrollModal 
          isOpen={showBioEnroll} 
          onClose={() => setShowBioEnroll(false)} 
      />
      <BiometricSettingsModal 
          isOpen={showBioSettings} 
          onClose={() => setShowBioSettings(false)} 
          onOpenEnroll={() => setShowBioEnroll(true)} 
      />

      {/* ─── SECRET COUPLE FEATURES MODALS & COMPONENTS ─── */}
      <CoupleWatermark userName={user?.name || user?.email?.split('@')[0] || 'User'} />

      {showVirtualTouch && (
        <VirtualTouchModal 
          socket={socket} 
          projectId={projectId} 
          user={user} 
          onClose={() => setShowVirtualTouch(false)} 
        />
      )}

      {showWatchTogether && (
        <WatchTogetherModal 
          socket={socket} 
          projectId={projectId} 
          user={user} 
          onClose={() => setShowWatchTogether(false)} 
        />
      )}

      {showCoupleVault && (
        <CoupleVaultModal 
          onClose={() => setShowCoupleVault(false)} 
        />
      )}

      {viewOnceActiveMsg && (
        <ViewOnceModal 
          message={viewOnceActiveMsg} 
          onClose={() => setViewOnceActiveMsg(null)} 
          onBurned={(burnedMsgId) => {
            if (socket && projectId) {
              socket.emit('message:view_once_opened', { messageId: burnedMsgId, projectId });
            }
            updateMessage({ ...viewOnceActiveMsg, viewed: true });
            setViewOnceActiveMsg(null);
          }} 
        />
      )}

      {/* BURN TIMER / SELF-DESTRUCT SELECTOR MODAL */}
      {showBurnTimerModal && (
        <div 
          style={{ position: 'fixed', inset: 0, zIndex: 999999, backgroundColor: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}
          onClick={() => setShowBurnTimerModal(false)}
        >
          <div 
            style={{ backgroundColor: '#111827', border: '1px solid #334155', borderRadius: '16px', padding: '20px', width: '320px', maxWidth: '92vw', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.7)' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#f97316', fontWeight: '700', fontSize: '16px' }}>
                <Flame size={20} />
                <span>Burn After Reading</span>
              </div>
              <X size={18} style={{ color: '#94a3b8', cursor: 'pointer' }} onClick={() => setShowBurnTimerModal(false)} />
            </div>

            <p style={{ color: '#94a3b8', fontSize: '13px', margin: '0 0 16px 0', lineHeight: '1.4' }}>
              Messages will automatically self-destruct from both devices and server after:
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {[
                { label: 'Off (Permanent)', val: 0 },
                { label: '10 Seconds 🔥', val: 10 },
                { label: '1 Minute 🔥', val: 60 },
                { label: '1 Hour 🔥', val: 3600 },
                { label: '24 Hours 🔥', val: 86400 }
              ].map(opt => (
                <div 
                  key={opt.val}
                  onClick={() => {
                    setSelfDestructTimer(opt.val);
                    setShowBurnTimerModal(false);
                  }}
                  style={{
                    padding: '10px 14px',
                    borderRadius: '8px',
                    backgroundColor: selfDestructTimer === opt.val ? 'rgba(249, 115, 22, 0.2)' : 'rgba(255,255,255,0.03)',
                    border: selfDestructTimer === opt.val ? '1px solid #f97316' : '1px solid #1f2937',
                    color: selfDestructTimer === opt.val ? '#f97316' : '#e2e8f0',
                    fontSize: '14px',
                    fontWeight: selfDestructTimer === opt.val ? '700' : '500',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer'
                  }}
                >
                  <span>{opt.label}</span>
                  {selfDestructTimer === opt.val && <Check size={16} color="#f97316" />}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ChatApp;
