    // 读主程序存在 RPHubDB 里的一项。官方 2.0.7 起聊天这类列表只存改动的小块（键是 [原键, 序号]），
    // 原键上那份不全：有小块时交给官方自己的读法去拼。
    function readAppValue(db, key) {
        return new Promise((resolve, reject) => {
            const store = db.transaction('store', 'readonly').objectStore('store');
            const request = store.get(key);
            const pages = store.count(IDBKeyRange.bound([key, 0], [key, []]));
            pages.onsuccess = () => resolve(pages.result && window.RPHubStorage
                ? window.RPHubStorage.getStoredValue(key.slice('rp_hub_'.length)) : request.result);
            request.onerror = pages.onerror = (event) => reject(event.target.error || new Error('IndexedDB read failed'));
        });
    }
