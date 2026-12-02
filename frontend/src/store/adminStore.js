import { create } from 'zustand';
import { apiFetch } from '../utils/api';

export const useAdminStore = create((set) => ({
    users: [],
    isLoading: false,
    error: null,
    fetchUsers: async () => {
        set({ isLoading: true, error: null });
        try {
            const res = await apiFetch('/api/admin/users');
            const data = await res.json().catch(() => ([]));
            if (!res.ok) throw new Error(data?.message || 'Failed to fetch team members');
            set({ users: Array.isArray(data) ? data : [], isLoading: false, error: null });
        } catch (error) {
            set({ error: error.message || 'Failed to fetch team members', isLoading: false });
        }
    },
    createUser: async (userData) => {
        const res = await apiFetch('/api/admin/users', {
            method: 'POST',
            body: JSON.stringify(userData)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.message || 'Failed to create user');

        set((state) => ({
            users: [...(Array.isArray(state.users) ? state.users : []), data]
        }));
        return data;
    },
    updateUserStatus: async (userId, action) => {
        const res = await apiFetch(`/api/admin/users/${userId}/${action}`, {
            method: 'PUT'
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.message || 'Failed to update user status');

        if (data?.user) {
            set((state) => ({
                users: (Array.isArray(state.users) ? state.users : []).map(u => (u && u._id === userId ? data.user : u))
            }));
        }
    },
    removeUser: async (userId) => {
        const res = await apiFetch(`/api/admin/users/${userId}`, {
            method: 'DELETE'
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.message || 'Failed to remove user');

        if (data?.user) {
            set((state) => ({
                users: (Array.isArray(state.users) ? state.users : []).map(u => (u && u._id === userId ? data.user : u))
            }));
        }
    }
}));
